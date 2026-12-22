<?php

namespace EggSwitch\Http\Controllers;

use EggSwitch\Models\AllowedEgg;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Pterodactyl\Facades\Activity;
use Pterodactyl\Models\Egg;

/**
 * The administrator's side of the whitelist (the screen of Admin → Egg Switch). The two
 * lists are independent flags of one entry: `self_service` (the tab offered to the
 * owners) and `for_addon` (reserved for a call from another extension, never offered in
 * the tab). Support\EggWhitelist reads the same table for everyone else.
 *
 * Root administrators only: the panel's admin API group already refuses anyone else, and
 * every action checks it again (nothing here may depend on a route group alone).
 */
class AllowedEggController
{
    public function index(Request $request): JsonResponse
    {
        $this->assertRoot($request);

        // Only what the screen shows: eggs carry heavy columns (install scripts).
        $eggs = Egg::query()->select(['id', 'name', 'description'])->with('tags')->orderBy('name')->get();
        $byId = $eggs->keyBy('id');

        return new JsonResponse([
            'entries' => AllowedEgg::query()->orderBy('egg_id')->get()->map(function (AllowedEgg $entry) use ($byId) {
                $egg = $byId->get($entry->egg_id);

                return $this->entryFields($entry) + [
                    // Null for an egg deleted from the panel: the entry stays visible, so it can be removed.
                    'egg_name' => $egg?->name,
                    'tags' => $egg ? $egg->tags->pluck('name')->values()->all() : [],
                ];
            })->values(),
            'eggs' => $eggs->map(fn (Egg $egg) => [
                'id' => $egg->id,
                'name' => $egg->name,
                'description' => $egg->description,
                'tags' => $egg->tags->pluck('name')->values()->all(),
            ])->values(),
        ]);
    }

    /** Creates the entry of this egg, or replaces it when the egg is already listed. */
    public function store(Request $request): JsonResponse
    {
        $this->assertRoot($request);

        $data = $request->validate([
            'egg_id' => ['required', 'integer', 'min:1', 'exists:eggs,id'],
        ] + $this->fieldRules());

        // The change and its trace stand or fall together: the whitelist decides who may wipe a server.
        // Two simultaneous requests for a new egg: the second hits the unique index and simply
        // replaces the entry the first one created.
        $entry = null;
        for ($attempt = 1; $entry === null; $attempt++) {
            try {
                $entry = DB::transaction(function () use ($request, $data) {
                    $entry = AllowedEgg::query()->updateOrCreate(['egg_id' => $data['egg_id']], $this->fields($data));
                    $this->log($request, $entry->wasRecentlyCreated ? 'created' : 'updated', $entry);

                    return $entry;
                });
            } catch (UniqueConstraintViolationException $exception) {
                if ($attempt >= 2) {
                    throw $exception;
                }
            }
        }

        return new JsonResponse(['data' => $this->entryFields($entry)], $entry->wasRecentlyCreated ? 201 : 200);
    }

    public function update(Request $request, string $allowedEgg): JsonResponse
    {
        $this->assertRoot($request);

        // Looked up here and not by route binding: the panel resolves bindings BEFORE it checks
        // the administrator, so a non-admin would get a 404 or a 403 depending on the id.
        $allowedEgg = AllowedEgg::query()->findOrFail($allowedEgg);

        // The egg of an entry does not change: another egg is another entry.
        $fields = $this->fields($request->validate($this->fieldRules()));

        DB::transaction(function () use ($request, $allowedEgg, $fields) {
            $previous = $allowedEgg->only(['label', 'self_service', 'for_addon']);
            $allowedEgg->update($fields);
            $this->log($request, 'updated', $allowedEgg, ['previous' => $previous]);
        });

        return new JsonResponse(['data' => $this->entryFields($allowedEgg)]);
    }

    public function destroy(Request $request, string $allowedEgg): JsonResponse
    {
        $this->assertRoot($request);

        $allowedEgg = AllowedEgg::query()->findOrFail($allowedEgg);

        DB::transaction(function () use ($request, $allowedEgg) {
            $allowedEgg->delete();
            $this->log($request, 'deleted', $allowedEgg);
        });

        return new JsonResponse(null, 204);
    }

    private function assertRoot(Request $request): void
    {
        abort_unless($request->user()?->root_admin, 403, 'This action is unauthorized.');
    }

    /** @return array<string, list<string>> */
    private function fieldRules(): array
    {
        return [
            'label' => ['required', 'string', 'max:255'],
            'description' => ['nullable', 'string', 'max:5000'],
            'self_service' => ['required', 'boolean'],
            'for_addon' => ['required', 'boolean'],
        ];
    }

    /**
     * @param  array<string, mixed>  $data
     * @return array{label: string, description: string|null, self_service: bool, for_addon: bool}
     */
    private function fields(array $data): array
    {
        return [
            'label' => $data['label'],
            'description' => $data['description'] ?? null,
            'self_service' => (bool) $data['self_service'],
            'for_addon' => (bool) $data['for_addon'],
        ];
    }

    /** @return array{id: int, egg_id: int, label: string, description: string|null, self_service: bool, for_addon: bool} */
    private function entryFields(AllowedEgg $entry): array
    {
        return [
            'id' => $entry->id,
            'egg_id' => $entry->egg_id,
            'label' => $entry->label,
            'description' => $entry->description,
            'self_service' => $entry->self_service,
            'for_addon' => $entry->for_addon,
        ];
    }

    /**
     * The whitelist decides who may wipe a server: its changes are traced.
     *
     * @param  array<string, mixed>  $extra
     */
    private function log(Request $request, string $change, AllowedEgg $entry, array $extra = []): void
    {
        $log = Activity::event("eggswitch:allowed-egg.{$change}")
            ->actor($request->user())
            ->property([
                'egg_id' => $entry->egg_id,
                'label' => $entry->label,
                'self_service' => $entry->self_service,
                'for_addon' => $entry->for_addon,
            ] + $extra);

        $egg = Egg::query()->find($entry->egg_id);
        if ($egg) {
            $log->subject($egg);
        }

        $log->log();
    }
}
