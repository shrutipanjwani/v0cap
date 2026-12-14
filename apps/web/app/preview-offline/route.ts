function unavailable() {
  return Response.json({ error: 'Paper trading is offline in this frontend preview.' },
    { status: 503, headers: { 'Cache-Control': 'no-store' } });
}

export { unavailable as GET, unavailable as POST, unavailable as PUT, unavailable as PATCH, unavailable as DELETE };
