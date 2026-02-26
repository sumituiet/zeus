import { NextRequest, NextResponse } from 'next/server';
import { getFullMenu } from '@/lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ restaurant_id: string }> }
) {
  try {
    const { restaurant_id } = await params;
    const menu = getFullMenu(restaurant_id);
    if (!menu) {
      return NextResponse.json(
        { error: 'Restaurant not found' },
        { status: 404 }
      );
    }
    return NextResponse.json(menu);
  } catch (err) {
    console.error('Menu API error:', err);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
