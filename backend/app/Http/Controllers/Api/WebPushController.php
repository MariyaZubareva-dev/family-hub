<?php

namespace App\Http\Controllers\Api;

use App\Services\Notifications\WebPushService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class WebPushController extends BaseApiController
{
    public function channel(Request $request): JsonResponse
    {
        abort_unless($this->membership($request)->canViewSection('calendar'), 403);
        $user = $request->user();
        $hasTelegram = filled($user->telegram_user_id);

        return response()->json([
            'has_telegram' => $hasTelegram,
            'channel' => $hasTelegram ? $user->calendar_notification_channel : 'PUSH',
        ])->header('Cache-Control', 'no-store');
    }

    public function updateChannel(Request $request): JsonResponse
    {
        abort_unless($this->membership($request)->canViewSection('calendar'), 403);
        $user = $request->user();
        abort_unless(filled($user->telegram_user_id), 422, 'Сначала привяжите Telegram.');
        $data = $request->validate(['channel' => ['required', 'in:PUSH,TELEGRAM,BOTH']]);
        $user->update(['calendar_notification_channel' => $data['channel']]);

        return response()->json(['has_telegram' => true, 'channel' => $data['channel']]);
    }

    public function show(Request $request): JsonResponse
    {
        $session = $this->session($request);

        return response()->json(['public_key' => WebPushService::configured() ? config('webpush.public_key') : null,
            'subscribed' => DB::table('web_push_subscriptions')->where('session_hash', $session)->exists()])
            ->header('Cache-Control', 'no-store');
    }

    public function store(Request $request): JsonResponse
    {
        $session = $this->session($request);
        abort_unless(WebPushService::configured(), 503, 'Уведомления пока не настроены на сервере.');
        $data = $request->validate([
            'endpoint' => ['required', 'string', 'max:2048'],
            'keys.p256dh' => ['required', 'string', 'regex:/^[A-Za-z0-9_-]{87}$/D'],
            'keys.auth' => ['required', 'string', 'regex:/^[A-Za-z0-9_-]{22}$/D'],
        ]);
        abort_unless(WebPushService::allowedEndpoint($data['endpoint']), 422, 'Откройте Family Hub с домашнего экрана iPhone.');

        DB::transaction(function () use ($data, $session) {
            abort_unless(DB::table('browser_sessions')->where('token_hash', $session)->lockForUpdate()->first(), 401);
            $hash = hash('sha256', $data['endpoint']);
            DB::table('web_push_subscriptions')->where('session_hash', $session)->where('endpoint_hash', '!=', $hash)->delete();
            DB::table('web_push_subscriptions')->upsert([[
                'id' => (string) Str::ulid(),
                'endpoint_hash' => $hash,
                'endpoint' => $data['endpoint'],
                'p256dh' => $data['keys']['p256dh'],
                'auth' => $data['keys']['auth'],
                'session_hash' => $session,
                'created_at' => now(),
                'updated_at' => now(),
            ]], ['endpoint_hash'], ['endpoint', 'p256dh', 'auth', 'session_hash', 'updated_at']);
        });

        return response()->json(['subscribed' => true]);
    }

    public function destroy(Request $request): JsonResponse
    {
        DB::table('web_push_subscriptions')->where('session_hash', $this->session($request))->delete();

        return response()->json(['subscribed' => false]);
    }

    private function session(Request $request): string
    {
        abort_unless($this->membership($request)->canViewSection('calendar'), 403);
        $token = $request->cookie('fh_browser_session');
        abort_unless(is_string($token), 401, 'Войдите в Family Hub на iPhone.');
        $hash = hash('sha256', $token);
        abort_unless(DB::table('browser_sessions')->where('token_hash', $hash)
            ->where('user_id', $request->user()->id)->where('expires_at', '>', now())->exists(), 401);

        return $hash;
    }
}
