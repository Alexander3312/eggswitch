<?php

namespace EggSwitch\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Pterodactyl\Models\Backup;
use Pterodactyl\Models\Egg;
use Pterodactyl\Models\Server;
use Pterodactyl\Models\User;

/**
 * "In flight" state of an egg switch request. The history lives in the panel's
 * activity log (Activity::event('eggswitch:...')); this table only keeps the
 * current state, with a single active row (status in ACTIVE_STATUSES) per
 * server_id at a time, enforced by the code (no portable partial unique index
 * on MySQL), see EggSwitchRequestService.
 *
 * @property int $id
 * @property int $server_id
 * @property int $target_egg_id
 * @property string $source
 * @property string|null $docker_image
 * @property array<string, mixed>|null $environment
 * @property bool $with_backup
 * @property int|null $backup_id
 * @property string|null $backup_uuid
 * @property string $status
 * @property int $requested_by
 * @property string|null $failed_reason
 */
class PendingReinstall extends Model
{
    public const STATUS_WAITING_BACKUP = 'waiting_backup';
    public const STATUS_READY_TO_WIPE = 'ready_to_wipe';
    public const STATUS_WIPING = 'wiping';
    public const STATUS_DONE = 'done';
    public const STATUS_FAILED = 'failed';
    public const STATUS_CANCELLED = 'cancelled';

    public const ACTIVE_STATUSES = [
        self::STATUS_WAITING_BACKUP,
        self::STATUS_READY_TO_WIPE,
        self::STATUS_WIPING,
    ];

    public const CANCELLABLE_STATUSES = [
        self::STATUS_WAITING_BACKUP,
        self::STATUS_READY_TO_WIPE,
    ];

    public const SOURCE_SELF_SERVICE = 'self_service';
    public const SOURCE_ADDON = 'addon';

    protected $table = 'ext_eggswitch_pending_reinstalls';

    protected $guarded = ['id'];

    // Never serialized: whoever returns this model as JSON (a reply of this
    // extension or of another one) would otherwise expose the id of the user who
    // made the request, the backup ids and the resolved environment. Reading
    // these attributes in PHP is not affected. Relations too, once loaded: the
    // requester's account and the backup row are not for the client to see.
    protected $hidden = [
        'requested_by', 'backup_id', 'backup_uuid', 'environment',
        'requestedBy', 'backup', 'server', 'targetEgg',
    ];

    protected $casts = [
        'environment' => 'array',
        'with_backup' => 'bool',
        'requested_at' => 'datetime',
        'cancelled_at' => 'datetime',
    ];

    /** @return BelongsTo<Server, $this> */
    public function server(): BelongsTo
    {
        return $this->belongsTo(Server::class);
    }

    /** @return BelongsTo<Egg, $this> */
    public function targetEgg(): BelongsTo
    {
        return $this->belongsTo(Egg::class, 'target_egg_id');
    }

    /** @return BelongsTo<Backup, $this> */
    public function backup(): BelongsTo
    {
        return $this->belongsTo(Backup::class);
    }

    /** @return BelongsTo<User, $this> */
    public function requestedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'requested_by');
    }

    public function isCancellable(): bool
    {
        return in_array($this->status, self::CANCELLABLE_STATUSES, true);
    }
}
