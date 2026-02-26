import { NextRequest, NextResponse } from 'next/server';
import { getSession, updateSessionState } from '@/lib/db';
import type { SessionState } from '@/lib/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type EditType = 'increment' | 'decrement' | 'remove' | 'set';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { session_id, index, type, qty } = body as {
      session_id: string;
      index: number;
      type: EditType;
      qty?: number;
    };

    if (!session_id || typeof index !== 'number' || !type) {
      return NextResponse.json({ error: 'session_id, index, and type are required' }, { status: 400 });
    }

    const sessionRow = getSession(session_id);
    if (!sessionRow) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    const state: SessionState = JSON.parse(sessionRow.state_json);
    if (index < 0 || index >= state.cart.length) {
      return NextResponse.json({ error: 'Invalid cart index' }, { status: 400 });
    }

    const item = state.cart[index];

    if (type === 'remove') {
      state.cart.splice(index, 1);
    } else if (type === 'increment') {
      item.qty += 1;
      item.line_total_cents = item.qty * item.unit_price_cents;
    } else if (type === 'decrement') {
      item.qty -= 1;
      if (item.qty <= 0) {
        state.cart.splice(index, 1);
      } else {
        item.line_total_cents = item.qty * item.unit_price_cents;
      }
    } else if (type === 'set') {
      const nextQty = Math.max(0, Math.floor(qty || 0));
      if (nextQty === 0) {
        state.cart.splice(index, 1);
      } else {
        item.qty = nextQty;
        item.line_total_cents = item.qty * item.unit_price_cents;
      }
    }

    if (state.phase === 'confirming' && state.cart.length === 0) {
      state.phase = 'ordering';
    }

    updateSessionState(session_id, state);

    return NextResponse.json({
      cart: state.cart,
      state,
      assistantText: 'Cart updated.',
    });
  } catch (err) {
    console.error('Cart edit error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

