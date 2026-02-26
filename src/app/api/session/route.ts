import { NextRequest, NextResponse } from 'next/server';
import { createSession, getSession } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const restaurantId = (body as Record<string, string>).restaurant_id || 'demo';

    // Check for existing session from cookie
    const existingSessionId = request.cookies.get('session_id')?.value;
    if (existingSessionId) {
      const existing = getSession(existingSessionId);
      if (existing && existing.restaurant_id === restaurantId) {
        return NextResponse.json({
          session_id: existing.id,
          restaurant_id: existing.restaurant_id,
          state: JSON.parse(existing.state_json),
        });
      }
    }

    const sessionId = createSession(restaurantId);

    const response = NextResponse.json({
      session_id: sessionId,
      restaurant_id: restaurantId,
      state: {
        language: 'en',
        cart: [],
        pendingQuestions: [],
        phase: 'ordering',
        failureCount: 0,
        conversationHistory: [],
      },
    });

    response.cookies.set('session_id', sessionId, {
      httpOnly: false,
      path: '/',
      maxAge: 60 * 60 * 24,
    });

    return response;
  } catch (err) {
    console.error('Session start error:', err);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
