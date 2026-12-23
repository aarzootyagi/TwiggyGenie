import { loadWebEnv } from '@twiggy/config';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export function GET() {
  const env = loadWebEnv();

  return NextResponse.json({
    status: 'ok',
    service: 'web',
    app: env.NEXT_PUBLIC_APP_NAME,
  });
}
