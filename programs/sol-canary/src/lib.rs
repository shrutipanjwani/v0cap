use pinocchio::{
    account_info::AccountInfo,
    cpi::{get_return_data, slice_invoke_signed, ReturnData},
    entrypoint,
    instruction::{AccountMeta, Instruction, Seed, Signer},
    program_error::ProgramError,
    pubkey::{find_program_address, Pubkey},
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    ProgramResult,
};

entrypoint!(process);

const PHOENIX: Pubkey = [
    206, 112, 214, 251, 86, 142, 67, 235, 252, 150, 74, 144, 21, 108, 59, 233, 86, 59, 8, 23, 6,
    124, 171, 105, 78, 188, 131, 239, 221, 179, 126, 134,
];
const DELEGATED_IOC: [u8; 8] = [0xa0, 0x23, 0x15, 0xeb, 0x6e, 0xb6, 0xf5, 0x41];
const HAWKEYE: Pubkey = [
    6, 84, 204, 89, 148, 190, 223, 156, 81, 62, 147, 154, 229, 213, 36, 68, 175, 133, 0, 46, 1, 30,
    156, 240, 76, 21, 197, 11, 72, 28, 178, 20,
];
const ORDERBOOK_HEADER: [u8; 8] = [65, 1, 40, 241, 166, 14, 86, 188];
const TRADER_HEADER: [u8; 8] = [41, 97, 73, 105, 110, 214, 112, 9];
const VIEW_BBO: [u8; 8] = [55, 95, 35, 45, 83, 175, 18, 82];
const BBO_RESULT: [u8; 8] = [113, 65, 167, 31, 163, 31, 202, 239];
const VIEW_ASSET: [u8; 8] = [32, 18, 175, 254, 161, 237, 77, 155];
const ASSET_RESULT: [u8; 8] = [185, 29, 94, 40, 248, 255, 88, 219];
const SEED: &[u8] = b"v0cap-canary";
const READY: u8 = 1;
const OPEN: u8 = 2;
const SPENT: u8 = 3;
const HEADER: usize = 98;
const MAX_ENTRY_TICKS: u64 = 50_000;

fn word(bytes: &[u8]) -> Result<u64, ProgramError> {
    Ok(u64::from_le_bytes(
        bytes
            .try_into()
            .map_err(|_| ProgramError::InvalidInstructionData)?,
    ))
}

fn sol_asset_id(book: &AccountInfo) -> Result<[u8; 4], ProgramError> {
    let data = book.try_borrow_data()?;
    if !book.is_owned_by(&PHOENIX)
        || data.len() < 64
        || data[..8] != ORDERBOOK_HEADER
        || data[9] != 2
        || &data[40..56] != b"SOL\0\0\0\0\0\0\0\0\0\0\0\0\0"
        || word(&data[56..64])? != 100
    {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(data[32..36].try_into().unwrap())
}

#[inline(never)]
fn hawkeye_read(
    accounts: &[AccountInfo],
    payload: &[u8],
    tail: &[usize],
) -> Result<ReturnData, ProgramError> {
    let infos: Vec<_> = [0, 2]
        .into_iter()
        .chain(7..accounts.len() - 2)
        .chain([6])
        .chain(tail.iter().copied())
        .map(|i| &accounts[i])
        .collect();
    let metas: Vec<_> = infos
        .iter()
        .map(|a| AccountMeta::new(a.key(), false, false))
        .collect();
    invoke(
        &Instruction {
            program_id: &HAWKEYE,
            accounts: &metas,
            data: payload,
        },
        &infos,
        &[],
    )?;
    get_return_data().ok_or(ProgramError::InvalidAccountData)
}

#[inline(never)]
fn invoke(ix: &Instruction, infos: &[&AccountInfo], seeds: &[Signer]) -> ProgramResult {
    slice_invoke_signed(ix, infos, seeds)
}

#[inline(never)]
fn check_price(accounts: &[AccountInfo], price: u64, exit: bool) -> ProgramResult {
    let n = accounts.len();
    let result = hawkeye_read(accounts, &VIEW_BBO, &[n - 2, n - 1])?;
    if result.program_id() != &HAWKEYE
        || result.len() != 64
        || result[..8] != BBO_RESULT
        || result[8..10] != [1, 0]
        || result[10] & 3 != 3
    {
        return Err(ProgramError::InvalidAccountData);
    }
    let bid = word(&result[16..24])?;
    let ask = word(&result[24..32])?;
    let sum = u128::from(bid) + u128::from(ask);
    let limit = u128::from(price) * 20_000;
    if bid == 0 || ask <= bid || (!exit && limit > sum * 10_010) || (exit && limit < sum * 9_990) {
        return Err(ProgramError::InvalidArgument);
    }
    Ok(())
}

#[inline(never)]
fn check_position(accounts: &[AccountInfo], asset: [u8; 4], expected: u64) -> ProgramResult {
    let mut payload = [0u8; 16];
    payload[..8].copy_from_slice(&VIEW_ASSET);
    payload[8..12].copy_from_slice(&asset);
    let result = hawkeye_read(accounts, &payload, &[5])?;
    if result.program_id() != &HAWKEYE
        || result.len() != 128
        || result[..8] != ASSET_RESULT
        || result[8..12] != asset
        || result[12..14] != [1, 0]
        || word(&result[24..32])? != expected
    {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(())
}

fn process(program: &Pubkey, accounts: &[AccountInfo], instruction: &[u8]) -> ProgramResult {
    let [actor, state, hawkeye, market_accounts @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !actor.is_signer() || !state.is_writable() || !state.is_owned_by(program) {
        return Err(ProgramError::InvalidAccountData);
    }
    if !(11..=32).contains(&market_accounts.len())
        || market_accounts[0].key() != &PHOENIX
        || hawkeye.key() != &HAWKEYE
    {
        return Err(ProgramError::IncorrectProgramId);
    }
    let (authority, bump) = find_program_address(&[SEED, state.key()], program);
    if market_accounts[3].key() != &authority {
        return Err(ProgramError::InvalidSeeds);
    }
    let (op, args) = instruction
        .split_first()
        .ok_or(ProgramError::InvalidInstructionData)?;
    let clock = Clock::get()?;
    let now = u64::try_from(clock.unix_timestamp).map_err(|_| ProgramError::InvalidArgument)?;
    let asset = sol_asset_id(&market_accounts[market_accounts.len() - 2])?;
    let mut data = state.try_borrow_mut_data()?;
    if data.len() != HEADER + 32 * market_accounts.len() {
        return Err(ProgramError::InvalidAccountData);
    }
    if *op == 0 {
        if !state.is_signer() || data.iter().any(|b| *b != 0) || args.len() != 88 {
            return Err(ProgramError::InvalidInstructionData);
        }
        if state.lamports() < Rent::get()?.minimum_balance(data.len()) {
            return Err(ProgramError::AccountNotRentExempt);
        }
        let (permission, _) =
            find_program_address(&[b"permission", actor.key(), &authority], &PHOENIX);
        let trader = market_accounts[5].try_borrow_data()?;
        if market_accounts[4].key() != &permission
            || !market_accounts[5].is_owned_by(&PHOENIX)
            || trader.len() < 88
            || trader[..8] != TRADER_HEADER
            || &trader[56..88] != actor.key()
        {
            return Err(ProgramError::InvalidAccountData);
        }
        let entry_cap = word(&args[64..72])?;
        let exit_floor = word(&args[72..80])?;
        let deadline = word(&args[80..88])?;
        if entry_cap == 0
            || entry_cap > MAX_ENTRY_TICKS
            || exit_floor == 0
            || exit_floor > entry_cap
            || deadline <= now
            || deadline - now > 900
        {
            return Err(ProgramError::InvalidArgument);
        }
        data[0] = READY;
        data[1] = bump;
        data[2..90].copy_from_slice(args);
        for (target, account) in data[HEADER..].chunks_exact_mut(32).zip(market_accounts) {
            target.copy_from_slice(account.key());
        }
        return Ok(());
    }

    if args.len() != 32
        || data[2..34] != actor.key()[..]
        || data[1] != bump
        || !data[HEADER..]
            .chunks_exact(32)
            .zip(market_accounts)
            .all(|(a, b)| a == b.key())
    {
        return Err(ProgramError::InvalidAccountData);
    }
    let price = word(&args[..8])?;
    let last_slot = word(&args[8..16])?;
    if last_slot < clock.slot || last_slot - clock.slot > 5 {
        return Err(ProgramError::InvalidArgument);
    }
    let exit = match (*op, data[0]) {
        (1, READY) if now < word(&data[82..90])? && price > 0 && price <= word(&data[66..74])? => {
            false
        }
        (2, OPEN)
            if price >= word(&data[74..82])? && now >= word(&data[90..98])?.saturating_add(10) =>
        {
            true
        }
        _ => return Err(ProgramError::InvalidInstructionData),
    };
    let mut packet = Vec::with_capacity(80);
    packet.extend(DELEGATED_IOC);
    packet.extend([2, u8::from(exit), 1]);
    packet.extend(price.to_le_bytes());
    packet.extend(1u64.to_le_bytes());
    packet.push(0);
    packet.extend(1u64.to_le_bytes());
    packet.extend(0u64.to_le_bytes());
    packet.extend([0, 0]);
    packet.extend(&args[16..32]);
    packet.push(1);
    packet.extend(last_slot.to_le_bytes());
    packet.extend([if exit { 128 } else { 0 }, 0]);
    let metas: Vec<_> = market_accounts
        .iter()
        .enumerate()
        .map(|(i, a)| AccountMeta::new(a.key(), i >= 2 && i != 3, i == 3))
        .collect();
    let infos: Vec<_> = market_accounts.iter().collect();
    data[0] = if exit { SPENT } else { OPEN };
    data[90..98].copy_from_slice(&now.to_le_bytes());
    drop(data);
    check_price(market_accounts, price, exit)?;
    check_position(market_accounts, asset, u64::from(exit))?;
    let bump_seed = [bump];
    let seeds = [
        Seed::from(SEED),
        Seed::from(state.key()),
        Seed::from(&bump_seed),
    ];
    invoke(
        &Instruction {
            program_id: &PHOENIX,
            accounts: &metas,
            data: &packet,
        },
        &infos,
        &[Signer::from(&seeds)],
    )?;
    check_position(market_accounts, asset, u64::from(!exit))
}
