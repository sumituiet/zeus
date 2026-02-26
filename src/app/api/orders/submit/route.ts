import { NextRequest, NextResponse } from 'next/server';
import { getSession, updateSessionState, createOrder } from '@/lib/db';
import type { SessionState } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { session_id } = body as { session_id: string };

    if (!session_id) {
      return NextResponse.json({ error: 'session_id required' }, { status: 400 });
    }

    const sessionRow = getSession(session_id);
    if (!sessionRow) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    const state: SessionState = JSON.parse(sessionRow.state_json);

    if (state.phase !== 'confirming') {
      return NextResponse.json(
        { error: 'Order can only be submitted during confirmation phase' },
        { status: 400 }
      );
    }

    if (state.cart.length === 0) {
      return NextResponse.json({ error: 'Cart is empty' }, { status: 400 });
    }

    const total = state.cart.reduce((sum, c) => sum + c.line_total_cents, 0);
    const orderId = createOrder(session_id, sessionRow.restaurant_id, state.cart, total);

    // Reset state
    state.cart = [];
    state.phase = 'ordering';
    state.pendingQuestions = [];
    updateSessionState(session_id, state);

    return NextResponse.json({ order_id: orderId, total_cents: total, status: 'confirmed' });
  } catch (err) {
    console.error('Order submit error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
