<?php

namespace App\Services;

use App\Models\FamilyMember;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

class FamilyRealtime
{
    public static function enabled(): bool
    {
        return strlen((string) config('realtime.secret')) >= 32;
    }

    public static function ticket(FamilyMember $member): string
    {
        $scopes = ['family'];
        foreach (FamilyMember::SECTIONS as $section) {
            if ($member->canViewSection($section)) {
                $scopes[] = $section;
            }
        }
        $encode = static fn (string $value): string => rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
        $payload = $encode(json_encode([
            'family' => $member->family_id,
            'scopes' => $scopes,
            'exp' => now()->addSeconds(25)->timestamp,
        ], JSON_THROW_ON_ERROR));

        return $payload.'.'.$encode(hash_hmac('sha256', $payload, config('realtime.secret'), true));
    }

    public static function changed(string $familyId, string $scope): void
    {
        if (!self::enabled()) {
            return;
        }

        // Realtime is advisory: saving a change still works if the gateway is down.
        try {
            Http::connectTimeout(0.25)->timeout(0.5)->withoutRedirecting()
                ->withHeaders(['X-Realtime-Secret' => config('realtime.secret')])
                ->post(rtrim(config('realtime.url'), '/').'/internal/publish', [
                    'family' => $familyId, 'scope' => $scope,
                ])->throw();
        } catch (\Exception) {
            Log::debug('Family realtime gateway did not accept a notification.', ['scope' => $scope]);
        }
    }
}
