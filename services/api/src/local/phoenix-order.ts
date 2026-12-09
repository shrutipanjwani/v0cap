import assert from 'node:assert/strict';
import { Side } from '@ellipsis-labs/rise';
import { LocalnetTransactionError, resolveSdkLocalnetProgramPaths, SdkLocalnetContext } from '@ellipsis-labs/rise/litesvm';

const market = 'SOL';
const paths = resolveSdkLocalnetProgramPaths();
if (!paths.hawkeye) throw new Error('RISE_SDK_LOCALNET_HAWKEYE_SO is required to reconcile the resulting position.');

const context = await SdkLocalnetContext.fromDefaultFixture({ programPaths: paths });
const taker = context.getActor('taker0');
await context.setMarkPrice(market, 120);
await context.maker().placeLevels(market);

const before = await context.position(taker, market);
assert.equal(before.baseLots, 0n);

const belowAsk = await context.marketOrder(taker, market, Side.Bid, 1, 119);
await assert.rejects(
  () => context.trySend([belowAsk], taker),
  (error: unknown) => error instanceof LocalnetTransactionError && error.errorName() === 'OrderIocMinimumNotMet',
);
const afterRejectedOrder = await context.position(taker, market);
assert.equal(afterRejectedOrder.baseLots, before.baseLots);

const withinCap = await context.marketOrder(taker, market, Side.Bid, 1, 125);
const sent = await context.trySend([withinCap], taker);
const fills = sent.events().instructions.flatMap(instruction => instruction.events)
  .filter(event => event.eventType === 'OrderFilled');
const after = await context.position(taker, market);

assert.equal(fills.length, 1);
assert.equal(after.baseLots - before.baseLots, 100n);
console.log(`Phoenix LiteSVM: price cap rejected without a position change; ${fills.length} fill reconciled to ${after.baseLots} SOL base lots (1 SOL).`);
