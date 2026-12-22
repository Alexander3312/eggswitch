<?php

namespace EggSwitch\Http\Controllers;

use EggSwitch\Models\PendingReinstall;
use EggSwitch\Services\EggSwitchRequestService;
use EggSwitch\Services\EggSwitchScopeService;
use EggSwitch\Support\EggWhitelist;
use Illuminate\Http\JsonResponse;
use Illuminate\Auth\Access\AuthorizationException;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Validation\ValidationException;
use Pterodactyl\Exceptions\DisplayException;
use Pterodactyl\Exceptions\Http\Connection\DaemonConnectionException;
use Symfony\Component\HttpKernel\Exception\HttpExceptionInterface;
use Pterodactyl\Models\Egg;
use Pterodactyl\Models\Server;

class EggSwitchController
{
    /** How long the end of a request (done or failed) stays visible to the user. */
    private const RECENT_MINUTES = 15;

    private const OTHER_GROUP = 'Other (no tag)';

    private const NODE_CACHE_SECONDS = 10;

    public function __construct(
        private readonly EggSwitchScopeService $scope,
        private readonly EggSwitchRequestService $requests,
    ) {
    }

    /**
     * The eggs the user may choose from, grouped by tag. An egg with several tags
     * shows up under each of them, one without any under "Other (no tag)". Display data
     * only: everything is rechecked when the request is made.
     */
    public function eggs(Request $request, Server $server): JsonResponse
    {
        $this->scope->assertCanSwitch($request->user(), $server);

        $allowed = EggWhitelist::all();

        $eggs = Egg::query()
            ->select(['id', 'name', 'description'])
            ->whereIn('id', array_keys($allowed))
            ->with(['variables', 'tags'])
            ->get();

        /** @var array<string, array{name: string, other: bool, eggs: list<array<string, mixed>>}> $groups */
        $groups = [];
        foreach ($eggs as $egg) {
            $entry = [
                'id' => $egg->id,
                'label' => $allowed[$egg->id]['label'] ?? $egg->name,
                'description' => $allowed[$egg->id]['description'],
                // Only what the user may edit and see: the form never shows the rest.
                'variables' => $egg->variables
                    ->where('user_editable', true)
                    ->where('user_viewable', true)
                    ->map(fn ($variable) => [
                        'name' => $variable->name,
                        'env_variable' => $variable->env_variable,
                        'default_value' => $variable->default_value,
                        'rules' => $variable->rules,
                    ])
                    ->values()
                    ->all(),
            ];

            $tags = $egg->tags->isEmpty()
                ? [['slug' => '', 'name' => self::OTHER_GROUP]]
                : $egg->tags->map(fn ($tag) => ['slug' => mb_strtolower($tag->slug), 'name' => $tag->name])->all();

            foreach ($tags as $tag) {
                // Untagged eggs only (empty slug): a real tag with the same name is another group.
                $groups[$tag['slug']] ??= ['name' => $tag['name'], 'other' => $tag['slug'] === '', 'eggs' => []];
                $groups[$tag['slug']]['eggs'][] = $entry;
            }
        }

        // Alphabetical, "Other (no tag)" last; eggs sorted by label inside a group.
        uasort($groups, function (array $a, array $b): int {
            $aOther = $a['other'];
            $bOther = $b['other'];

            return $aOther === $bOther ? strcasecmp($a['name'], $b['name']) : ($aOther ? 1 : -1);
        });

        $data = [];
        foreach ($groups as $group) {
            usort($group['eggs'], fn (array $a, array $b): int => strcasecmp($a['label'], $b['label']));
            $data[] = ['name' => $group['name'], 'eggs' => $group['eggs']];
        }

        return new JsonResponse([
            'data' => $data,
            'current_egg_id' => $server->egg_id,
            'server' => [
                'backup_limit' => $server->backup_limit,
                'backup_used' => $server->backups()->nonFailed()->count(),
                // Cached a few seconds: a slow or unreachable node would otherwise tie up
                // a PHP worker on every call.
                'node_reachable' => Cache::remember(
                    'eggswitch:node-reachable:'.$server->node_id,
                    self::NODE_CACHE_SECONDS,
                    fn (): bool => $this->requests->isNodeReachable($server),
                ),
            ],
        ]);
    }

    /**
     * The active request, or the one that ended less than RECENT_MINUTES ago (done
     * or failed), so that a failure stays visible instead of the tab silently going
     * back to its initial state. A cancelled request is not shown, and it hides the
     * result of an older one (otherwise cancelling would show that older result again).
     */
    public function status(Request $request, Server $server): JsonResponse
    {
        $this->scope->assertCanSwitch($request->user(), $server);

        $pending = $this->requests->activePendingFor($server)->first();

        if (! $pending) {
            $pending = PendingReinstall::query()
                ->where('server_id', $server->id)
                ->where('updated_at', '>=', now()->subMinutes(self::RECENT_MINUTES))
                ->latest('id')
                ->first();

            if ($pending && ! in_array($pending->status, [PendingReinstall::STATUS_DONE, PendingReinstall::STATUS_FAILED], true)) {
                $pending = null;
            }
        }

        return new JsonResponse(['data' => self::publicFields($pending)]);
    }

    public function reinstall(Request $request, Server $server): JsonResponse
    {
        $validated = $request->validate([
            'egg_id' => 'required|integer',
            'environment' => 'sometimes|array|max:200',
            'environment.*' => 'nullable|string|max:4096',
            'with_backup' => 'sometimes|boolean',
            'confirm_server_name' => 'required|string',
        ]);

        // Only a request created by this call should be returned as its failure. This is
        // best-effort: a request from another tab, created between this read and a failure
        // that happens before this call creates its own row, could be returned instead
        // (two simultaneous requests from the owner; negligible). Exact matching would need
        // the service to throw an exception carrying the request id.
        $lastId = (int) PendingReinstall::query()->where('server_id', $server->id)->max('id');

        try {
            $pending = $this->requests->requestReinstall(
                $request->user(),
                $server,
                (int) $validated['egg_id'],
                $validated['confirm_server_name'],
                (bool) ($validated['with_backup'] ?? false),
                (array) ($validated['environment'] ?? []),
            );
        } catch (\Throwable $exception) {
            // Errors written for the user keep their own status. Anything else comes from
            // the switch itself (Wings, the panel's services): without a backup it runs in
            // this very request, the request is then recorded as failed with a fixed
            // reason, and that is what the interface gets, in the usual JSON shape. A Wings
            // error is an HTTP exception in the panel, but it belongs to the switch.
            if (($exception instanceof HttpExceptionInterface && ! $exception instanceof DaemonConnectionException)
                || $exception instanceof ValidationException
                || $exception instanceof DisplayException
                || $exception instanceof AuthorizationException) {
                throw $exception;
            }
            // An allowed entry whose egg was deleted since.
            if ($exception instanceof ModelNotFoundException) {
                abort(422, 'This game is not available for switching.');
            }

            $failed = PendingReinstall::query()
                ->where('server_id', $server->id)
                ->where('status', PendingReinstall::STATUS_FAILED)
                ->where('id', '>', $lastId)
                ->latest('id')
                ->first();

            if (! $failed) {
                throw $exception;
            }

            return new JsonResponse(['data' => self::publicFields($failed)], 202);
        }

        return new JsonResponse(['data' => self::publicFields($pending)], 202);
    }

    public function cancel(Request $request, Server $server): JsonResponse
    {
        $pending = $this->requests->cancel($request->user(), $server);

        return new JsonResponse(['data' => self::publicFields($pending)]);
    }

    /**
     * Never the model as is, even though it hides its internal fields: only what the
     * interface needs.
     *
     * @return array<string, mixed>|null
     */
    private static function publicFields(?PendingReinstall $pending): ?array
    {
        return $pending?->only(['id', 'status', 'with_backup', 'failed_reason', 'target_egg_id']);
    }
}
