<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('fair_rounds')) {
            return;
        }

        Schema::create('fair_rounds', function (Blueprint $table) {
            $table->id();
            $table->string('round_id', 96)->unique();
            $table->string('game', 32)->index();
            $table->unsignedBigInteger('user_id')->nullable()->index();
            $table->string('seed_commitment', 64);
            $table->string('commit_hash', 64)->index();
            $table->text('server_seed')->nullable();
            $table->text('client_seed')->nullable();
            $table->text('bet_data');
            $table->string('outcome', 64)->nullable();
            $table->string('status', 16)->default('pending');
            $table->timestamp('revealed_at')->nullable();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('fair_rounds');
    }
};
