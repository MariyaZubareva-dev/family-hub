<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('families', fn (Blueprint $table) => $table->boolean('finance_categories_initialized')->default(false));
        Schema::table('expense_categories', fn (Blueprint $table) => $table->unsignedInteger('sort_order')->default(0));
    }

    public function down(): void
    {
        Schema::table('expense_categories', fn (Blueprint $table) => $table->dropColumn('sort_order'));
        Schema::table('families', fn (Blueprint $table) => $table->dropColumn('finance_categories_initialized'));
    }
};
