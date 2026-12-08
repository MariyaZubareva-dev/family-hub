<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('credit_prepayments', function (Blueprint $table) {
            $table->boolean('interest_only_next')->default(false);
        });
    }

    public function down(): void
    {
        Schema::table('credit_prepayments', function (Blueprint $table) {
            $table->dropColumn('interest_only_next');
        });
    }
};
