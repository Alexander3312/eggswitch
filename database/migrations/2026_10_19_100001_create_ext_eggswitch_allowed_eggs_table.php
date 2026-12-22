<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        if (Schema::hasTable('ext_eggswitch_allowed_eggs')) {
            return;
        }

        Schema::create('ext_eggswitch_allowed_eggs', function (Blueprint $table) {
            $table->id();
            // No foreign key on eggs.id: an egg deleted from the panel must stay
            // visible (and removable) from the admin screen instead of blocking
            // the egg's deletion or vanishing by cascade.
            $table->unsignedInteger('egg_id')->unique();
            $table->string('label');
            $table->text('description')->nullable();
            // An egg can be in one, the other, both, or neither of the two lists
            // (see Support\EggWhitelist for why they are independent).
            $table->boolean('self_service')->default(false);
            $table->boolean('for_addon')->default(false);
            $table->timestamps();
        });

        // No pre-filled data: egg ids differ from one panel to another.
    }

    public function down(): void
    {
        Schema::dropIfExists('ext_eggswitch_allowed_eggs');
    }
};
