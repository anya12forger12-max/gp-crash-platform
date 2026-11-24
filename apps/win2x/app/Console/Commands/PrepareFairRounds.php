<?php namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Creates the provably-fair audit table on legacy installs whose canonical
 * schema is data.sql (the bundled Laravel migrations cannot be replayed there).
 */
class PrepareFairRounds extends Command
{
    protected $signature = 'fair:prepare';
    protected $description = 'Create the provably-fair rounds table if it is missing';

    public function handle(): int
    {
        DB::statement("
            CREATE TABLE IF NOT EXISTS `fair_rounds` (
                `id` bigint unsigned NOT NULL AUTO_INCREMENT,
                `round_id` varchar(96) NOT NULL,
                `game` varchar(32) NOT NULL,
                `user_id` bigint unsigned DEFAULT NULL,
                `seed_commitment` varchar(64) NOT NULL,
                `commit_hash` varchar(64) NOT NULL,
                `server_seed` text DEFAULT NULL,
                `client_seed` text DEFAULT NULL,
                `bet_data` text NOT NULL,
                `outcome` varchar(64) DEFAULT NULL,
                `status` varchar(16) NOT NULL DEFAULT 'pending',
                `revealed_at` timestamp NULL DEFAULT NULL,
                `created_at` timestamp NULL DEFAULT NULL,
                `updated_at` timestamp NULL DEFAULT NULL,
                PRIMARY KEY (`id`),
                UNIQUE KEY `fair_rounds_round_id_unique` (`round_id`),
                KEY `fair_rounds_commit_hash_index` (`commit_hash`),
                KEY `fair_rounds_game_index` (`game`),
                KEY `fair_rounds_user_id_index` (`user_id`)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        ");

        $this->info('Provably-fair audit table is ready.');
        return 0;
    }
}
