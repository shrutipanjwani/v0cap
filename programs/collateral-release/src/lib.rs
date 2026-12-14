use pinocchio::{
    account_info::AccountInfo,
    cpi::slice_invoke_signed,
    entrypoint,
    instruction::{AccountMeta, Instruction, Seed, Signer},
    program_error::ProgramError,
    pubkey::{find_program_address, Pubkey},
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    ProgramResult,
};

entrypoint!(process);

const ETERNAL: Pubkey = [
    206, 112, 214, 251, 86, 142, 67, 235, 252, 150, 74, 144, 21, 108, 59, 233, 86, 59, 8, 23, 6,
    124, 171, 105, 78, 188, 131, 239, 221, 179, 126, 134,
];
const BETA: Pubkey = [
    12, 55, 195, 191, 223, 144, 237, 92, 46, 111, 78, 223, 221, 213, 54, 141, 40, 254, 139, 232,
    27, 118, 34, 41, 116, 232, 167, 181, 136, 148, 78, 214,
];
const SYSTEM: Pubkey = [0; 32];
const VAULT: &[u8] = b"collateral";
const SYNC: [u8; 8] = [155, 219, 36, 36, 239, 128, 21, 65];
const WITHDRAW: [u8; 8] = [201, 104, 187, 105, 80, 204, 84, 138];
const TRADER: [u8; 8] = [41, 97, 73, 105, 110, 214, 112, 9];
const READY: u8 = 1;
const RELEASED: u8 = 2;
const FINISHED: u8 = 3;
const OWNER: core::ops::Range<usize> = 1..33;
const RELAY: core::ops::Range<usize> = 33..65;
const COMMITMENT: core::ops::Range<usize> = 65..97;
const VENUE: core::ops::Range<usize> = 97..129;
const AMOUNT: core::ops::Range<usize> = 129..137;
const EXPIRY: core::ops::Range<usize> = 137..145;
const STATE_BYTES: usize = 145;
const POSITION_MAP: usize = 224;
const POSITION_ENTRY_BYTES: usize = 40;
const NATIVE_SOL_ASSET_INDEX: u32 = 0xffff0000;

fn word(data: &[u8]) -> Result<u64, ProgramError> {
    Ok(u64::from_le_bytes(
        data.try_into()
            .map_err(|_| ProgramError::InvalidInstructionData)?,
    ))
}

fn collateral(
    trader: &AccountInfo,
    authority: &Pubkey,
    venue: &Pubkey,
) -> Result<u64, ProgramError> {
    let (expected, _) = find_program_address(&[b"trader", authority, &[0], &[0]], venue);
    let data = trader.try_borrow_data()?;
    if trader.key() != &expected
        || !trader.is_owned_by(venue)
        || data.len() < POSITION_MAP + 16
        || data[..8] != TRADER
        || data[56..88] != authority[..]
    {
        return Err(ProgramError::InvalidAccountData);
    }
    let map = &data[POSITION_MAP..];
    let count = word(&map[..8])?;
    let capacity = word(&map[8..16])?;
    if count > capacity || capacity > ((map.len() - 16) / POSITION_ENTRY_BYTES) as u64 {
        return Err(ProgramError::InvalidAccountData);
    }
    for entry in map[16..]
        .chunks_exact(POSITION_ENTRY_BYTES)
        .take(count as usize)
    {
        if entry[..4] == NATIVE_SOL_ASSET_INDEX.to_le_bytes() {
            return word(&entry[8..16]);
        }
    }
    Ok(0)
}

fn transfer(
    vault: &AccountInfo,
    dest: &AccountInfo,
    amount: u64,
    signer: &[Signer],
) -> ProgramResult {
    let mut payload = [0; 12];
    payload[..4].copy_from_slice(&2u32.to_le_bytes());
    payload[4..].copy_from_slice(&amount.to_le_bytes());
    let metas = [
        AccountMeta::new(vault.key(), true, true),
        AccountMeta::new(dest.key(), true, false),
    ];
    slice_invoke_signed(
        &Instruction {
            program_id: &SYSTEM,
            accounts: &metas,
            data: &payload,
        },
        &[vault, dest],
        signer,
    )
}

fn invoke_venue(
    accounts: &[AccountInfo],
    data: &[u8],
    withdraw: bool,
    signer: &[Signer],
) -> ProgramResult {
    let metas: Vec<_> = accounts
        .iter()
        .enumerate()
        .map(|(i, a)| {
            AccountMeta::new(a.key(), i >= 2 && !(withdraw && i == 3), withdraw && i == 3)
        })
        .collect();
    let infos: Vec<_> = accounts.iter().collect();
    slice_invoke_signed(
        &Instruction {
            program_id: accounts[0].key(),
            accounts: &metas,
            data,
        },
        &infos,
        signer,
    )
}

fn process(program: &Pubkey, accounts: &[AccountInfo], input: &[u8]) -> ProgramResult {
    let [actor, state, rest @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !actor.is_signer()
        || !state.is_owned_by(program)
        || !state.is_writable()
        || state.data_len() != STATE_BYTES
    {
        return Err(ProgramError::InvalidAccountData);
    }
    let (&op, args) = input
        .split_first()
        .ok_or(ProgramError::InvalidInstructionData)?;
    let mut grant = state.try_borrow_mut_data()?;
    if op == 0 {
        let [relay, venue] = rest else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        if !state.is_signer()
            || !grant.iter().all(|b| *b == 0)
            || args.len() != 48
            || word(&args[32..40])? == 0
            || word(&args[40..48])? <= Clock::get()?.slot
            || !venue.executable()
            || ![ETERNAL, BETA].contains(venue.key())
            || state.lamports() < Rent::get()?.minimum_balance(STATE_BYTES)
        {
            return Err(ProgramError::InvalidArgument);
        }
        grant[0] = READY;
        grant[OWNER].copy_from_slice(actor.key());
        grant[RELAY].copy_from_slice(relay.key());
        grant[COMMITMENT].copy_from_slice(&args[..32]);
        grant[VENUE].copy_from_slice(venue.key());
        grant[AMOUNT].copy_from_slice(&args[32..40]);
        grant[EXPIRY].copy_from_slice(&args[40..48]);
        return Ok(());
    }
    let [vault, system, venue @ ..] = rest else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let (authority, bump) = find_program_address(&[VAULT, state.key()], program);
    let owner = grant[OWNER] == actor.key()[..];
    if args != &grant[COMMITMENT]
        || (!owner && grant[RELAY] != actor.key()[..])
        || vault.key() != &authority
        || !vault.is_owned_by(&SYSTEM)
        || !vault.data_is_empty()
        || system.key() != &SYSTEM
    {
        return Err(ProgramError::InvalidArgument);
    }
    let seed = [bump];
    let seeds = [
        Seed::from(VAULT),
        Seed::from(state.key()),
        Seed::from(&seed),
    ];
    let signer = [Signer::from(&seeds)];
    if op == 3 && owner && venue.is_empty() {
        if grant[0] == READY {
            grant[0] = FINISHED;
        }
        return if vault.lamports() > 0 {
            transfer(vault, actor, vault.lamports(), &signer)
        } else {
            Ok(())
        };
    }
    if venue.len() < 6 || venue.len() > 32 || venue[0].key()[..] != grant[VENUE] {
        return Err(ProgramError::InvalidAccountData);
    }
    let amount = word(&grant[AMOUNT])?;
    match (op, grant[0]) {
        (1, READY) if Clock::get()?.slot <= word(&grant[EXPIRY])? => {
            let trader = &venue[3];
            let before = collateral(trader, &authority, venue[0].key())?;
            transfer(vault, trader, amount, &signer)?;
            invoke_venue(venue, &SYNC, false, &[])?;
            if collateral(trader, &authority, venue[0].key())?.checked_sub(before) != Some(amount) {
                return Err(ProgramError::InvalidAccountData);
            }
            grant[0] = RELEASED;
        }
        (2, RELEASED)
            if venue.len() >= 10
                && venue[3].key() == &authority
                && venue[6].key()[..] == grant[OWNER] =>
        {
            let trader = &venue[4];
            let before = collateral(trader, &authority, venue[0].key())?;
            let balance = venue[6].lamports();
            let mut payload = [0; 17];
            payload[..8].copy_from_slice(&WITHDRAW);
            payload[8] = 2;
            payload[9..].copy_from_slice(&amount.to_le_bytes());
            invoke_venue(venue, &payload, true, &signer)?;
            if before.checked_sub(collateral(trader, &authority, venue[0].key())?) != Some(amount)
                || venue[6].lamports().checked_sub(balance) != Some(amount)
            {
                return Err(ProgramError::InvalidAccountData);
            }
            grant[0] = FINISHED;
        }
        _ => return Err(ProgramError::InvalidInstructionData),
    }
    Ok(())
}
