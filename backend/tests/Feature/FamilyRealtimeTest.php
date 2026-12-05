<?php

namespace Tests\Feature;

use App\Models\{Family, FamilyMember, User};
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class FamilyRealtimeTest extends TestCase
{
    use RefreshDatabase;

    public function test_private_ticket_and_only_successful_family_writes_are_published(): void
    {
        $secret = str_repeat('r', 64);
        config(['realtime.secret' => $secret]);
        Http::fake(['http://realtime:8080/*' => Http::response(null, 204)]);

        $this->postJson('/api/v1/realtime/ticket')->assertUnauthorized();
        $user = User::create(['telegram_user_id' => 999123, 'first_name' => 'Мария']);
        $family = Family::create(['name' => 'Семья', 'created_by' => $user->id]);
        FamilyMember::create(['family_id' => $family->id, 'user_id' => $user->id, 'role' => 'USER',
            'status' => 'ACTIVE', 'section_visibility' => ['finance' => false]]);

        $ticket = $this->actingAs($user)->postJson('/api/v1/realtime/ticket')->assertOk()->json('ticket');
        [$payload, $signature] = explode('.', $ticket);
        $grant = json_decode(base64_decode(strtr($payload, '-_', '+/')), true);
        $this->assertSame($family->id, $grant['family']);
        $this->assertContains('shopping', $grant['scopes']);
        $this->assertNotContains('finance', $grant['scopes']);
        $this->assertSame(rtrim(strtr(base64_encode(hash_hmac('sha256', $payload, $secret, true)), '+/', '-_'), '='), $signature);
        $this->getJson('/api/v1/planned-purchases/store-items?sync=0')->assertOk();
        $this->postJson('/api/v1/planned-purchases/store-items', ['name' => ''])->assertUnprocessable();
        Http::assertNothingSent();

        $this->postJson('/api/v1/planned-purchases/store-items', ['name' => 'Молоко'])->assertCreated();
        Http::assertSent(fn ($request) => $request->url() === 'http://realtime:8080/internal/publish'
            && $request->hasHeader('X-Realtime-Secret', $secret)
            && $request['family'] === $family->id && $request['scope'] === 'shopping');
        Http::assertSentCount(1);

        Http::fake(['http://realtime:8080/*' => Http::response(null, 503)]);
        $this->postJson('/api/v1/planned-purchases/store-items', ['name' => 'Хлеб'])->assertCreated();
    }
}
