export const btcSettings = {
  twap: {name:'TWAP execution', parameter:'Slices', values:[5,2,3,4,8,10], min:2, max:30},
  grid: {name:'Price grid', parameter:'Grid spacing (ticks)', values:[2,1,3,4,5,8], min:1, max:50},
  ema: {name:'EMA crossover', parameter:'Slow EMA (bars)', values:[7,5,6,9,12,16], min:4, max:100},
  rsi: {name:'RSI recovery', parameter:'RSI entry level', values:[30,20,25,35,40,45], min:1, max:69},
} as const;
export type BtcPreset = keyof typeof btcSettings;
export type BtcExperiment = {market:'BTC-PERP'; preset:BtcPreset; notionalUsd:number; values:number[]; runtimeSha256?:string};
export function parseBtcExperiment(plan:BtcExperiment, maxUsd:number):BtcExperiment {
  if (!plan || plan.market!=='BTC-PERP' || !Object.hasOwn(btcSettings,plan.preset) ||
      !Number.isFinite(plan.notionalUsd) || plan.notionalUsd<0.01 || plan.notionalUsd>maxUsd ||
      (plan.runtimeSha256!==undefined && !/^[a-f0-9]{64}$/.test(plan.runtimeSha256)))
    throw Object.assign(Error('Choose a BTC strategy and a valid paper size.'),{statusCode:400});
  const {values}=plan, settings=btcSettings[plan.preset];
  if (!Array.isArray(values) || values.length<1 || values.length>6 || values[0]!==settings.values[0] ||
      new Set(values).size!==values.length || values.some(n=>!Number.isSafeInteger(n)||n<settings.min||n>settings.max))
    throw Object.assign(Error('Keep the original first and choose up to five distinct values for '+settings.parameter+'.'),{statusCode:400});
  return {market:'BTC-PERP',preset:plan.preset,notionalUsd:plan.notionalUsd,values:[...values],...(plan.runtimeSha256 && {runtimeSha256:plan.runtimeSha256})};
}
