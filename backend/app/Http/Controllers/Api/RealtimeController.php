<?php

namespace App\Http\Controllers\Api;

use App\Services\FamilyRealtime;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class RealtimeController extends BaseApiController
{
    public function ticket(Request $request): JsonResponse
    {
        $member = $this->membership($request);
        abort_unless(FamilyRealtime::enabled(), 503);

        return response()->json(['ticket' => FamilyRealtime::ticket($member)])
            ->header('Cache-Control', 'private, no-store');
    }
}
