<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        if (Schema::hasTable('ext_eggswitch_pending_reinstalls')) {
            return;
        }

        Schema::create('ext_eggswitch_pending_reinstalls', function (Blueprint $table) {
            $table->bigIncrements('id');
            $table->unsignedInteger('server_id');
            $table->unsignedInteger('target_egg_id');
            // Which whitelist the request was checked against ('self_service' for the
            // tab, 'addon' for another extension), so it can be checked again, against
            // the same list, right before the egg is changed.
            $table->string('source', 16)->default('self_service');
            // Docker image resolved when the request is made: the first image of the
            // target egg, or an image it declares (see EggSwitchRequestService).
            $table->string('docker_image')->nullable();
            // Variables to apply at the time of the egg change. JSON to stay generic
            // whatever the target egg.
            $table->json('environment')->nullable();
            $table->boolean('with_backup')->default(false);
            // backups.id is a bigIncrements (unlike servers/eggs/users).
            $table->unsignedBigInteger('backup_id')->nullable();
            // The panel reports the end of a backup by its uuid (OperationCompleted).
            $table->char('backup_uuid', 36)->nullable()->index();
            $table->enum('status', [
                'waiting_backup',
                'ready_to_wipe',
                'wiping',
                'done',
                'failed',
                'cancelled',
            ]);
            $table->unsignedInteger('requested_by');
            $table->timestamp('requested_at');
            $table->timestamp('cancelled_at')->nullable();
            $table->text('failed_reason')->nullable();
            $table->timestamps();

            $table->index(['server_id', 'status']);

            $table->foreign('server_id')->references('id')->on('servers')->cascadeOnDelete();
            $table->foreign('target_egg_id')->references('id')->on('eggs')->cascadeOnDelete();
            $table->foreign('backup_id')->references('id')->on('backups')->nullOnDelete();
            $table->foreign('requested_by')->references('id')->on('users')->cascadeOnDelete();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('ext_eggswitch_pending_reinstalls');
    }
};
