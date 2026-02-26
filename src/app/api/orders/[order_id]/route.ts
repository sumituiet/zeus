import { NextRequest, NextResponse } from 'next/server';
import { getOrder } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ order_id: string }> }
) {
  try {
    const { order_id } = await params;
    const order = getOrder(order_id);
    if (!order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }

    return NextResponse.json({
      id: order.id,
      session_id: order.session_id,
      restaurant_id: order.restaurant_id,
      items: JSON.parse(order.payload_json),
      total_cents: order.total_cents,
      status: order.status,
      created_at: order.created_at,
    });
  } catch (err) {
    console.error('Order fetch error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
