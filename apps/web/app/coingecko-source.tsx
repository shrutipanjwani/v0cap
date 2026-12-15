export default function CoinGeckoSource({ source = 'CoinGecko', logo = false }: { source?: string; logo?: boolean }) {
  if (!source.startsWith('CoinGecko')) return <>{source}</>;
  return <>
    <a className="coingecko-source" href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer" aria-label="Data provided by CoinGecko">
      {logo && <img src="/coingecko-mark.svg" alt="" width="16" height="16" />}
      CoinGecko
    </a>
    {source.slice('CoinGecko'.length)}
  </>;
}
