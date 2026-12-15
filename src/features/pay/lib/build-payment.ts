// Платёж покупателя: перевод SOL получателю + ключ reference (только чтение, для поиска продавцом) + memo со счётом.
import { AccountRole, address, type Address, type Instruction } from '@solana/kit'
import { getTransferSolInstruction } from '@solana-program/system'
import { getAddMemoInstruction } from '@solana-program/memo'
import type { TransactionSendingSigner } from '@solana/kit'

export function paymentInstructions(signer: TransactionSendingSigner, recipient: string, amountSol: number, reference?: string, memo?: string): Instruction[] {
  const lamports = BigInt(Math.round(amountSol * 1e9))
  const transfer = getTransferSolInstruction({ source: signer, destination: address(recipient) as Address, amount: lamports })
  const withRef: Instruction = reference
    ? { ...transfer, accounts: [...(transfer.accounts ?? []), { address: address(reference), role: AccountRole.READONLY }] }
    : transfer
  return memo ? [withRef, getAddMemoInstruction({ memo })] : [withRef]
}
