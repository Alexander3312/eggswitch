<?php

namespace EggSwitch\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * One row = an egg allowed for at least one of the two eggswitch uses
 * (self_service and/or for_addon). Support\EggWhitelist is the only facade
 * used elsewhere in the code and by other extensions.
 *
 * @property int $id
 * @property int $egg_id
 * @property string $label
 * @property string|null $description
 * @property bool $self_service
 * @property bool $for_addon
 */
class AllowedEgg extends Model
{
    protected $table = 'ext_eggswitch_allowed_eggs';

    protected $fillable = ['egg_id', 'label', 'description', 'self_service', 'for_addon'];

    protected $casts = [
        'egg_id' => 'int',
        'self_service' => 'bool',
        'for_addon' => 'bool',
    ];
}
