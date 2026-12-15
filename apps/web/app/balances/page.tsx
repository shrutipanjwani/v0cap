'use client';
import {useDashboardAccount} from '../dashboard';
import WalletAccess from '../wallet-access';
export default function Balances(){
  const {identity,funds,failed,balanceFailed,refresh}=useDashboardAccount();
  return <main className="dash-page wallet-page"><section><h1>Connected wallet</h1>
  {failed||balanceFailed?<p role="status">Balances unavailable. <button onClick={refresh}>Retry</button></p>:
  !identity?<p>Checking account…</p>:!identity.wallet?<div className="dash-row"><p>{identity.signedIn?'Link a Solana wallet in account settings.':'Sign in with a Solana wallet to see its funds.'}</p><WalletAccess/></div>:
  <><p className="dash-address wallet-address">{identity.wallet}</p><p>Solana mainnet · {funds?'Confirmed balances as of '+new Date(funds.asOf).toLocaleTimeString():'Reading balances…'}</p>
    {funds && <div className="wallet-assets"><div className="wallet-columns"><span>Asset</span><span>Available balance</span></div>{funds.assets.map(a=><div className="dash-row" key={a.mint}><div><strong>{a.symbol}</strong>{a.mint!=='native' && <small className="dash-address">{a.mint}</small>}</div><b>{a.amount}</b></div>)}</div>}</>}</section></main>;
}
