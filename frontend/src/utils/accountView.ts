import type { Movement } from '../api/movements'
import type { Account } from '../api/accounts'
import type { MovementType } from '../api/movementTypes'

/** Cómo se ve el libro desde una cuenta concreta. */
export interface AccountPerspective {
  accountId: number
  isMain: boolean
  /** Tipos cuya cuenta vinculada es ésta: sus movimientos se ven invertidos desde aquí. */
  linkedTypeIds: Set<number>
}

export function buildPerspective(
  accountId: number | null,
  accounts: Account[],
  types: MovementType[],
): AccountPerspective | null {
  if (accountId === null) return null
  const acc = accounts.find(a => a.id === accountId)
  if (!acc) return null
  return {
    accountId,
    isMain: acc.is_main,
    // La cuenta principal recibe los movimientos sin cuenta asignada, no por tipo vinculado
    linkedTypeIds: acc.is_main
      ? new Set<number>()
      : new Set(types.filter(tp => tp.linked_account_id === accountId).map(tp => tp.id)),
  }
}

/**
 * Cuánto mueve el saldo de esta cuenta, con su signo: positivo si entra, negativo si sale.
 * Devuelve null si el movimiento no afecta a la cuenta.
 *
 * El orden de las ramas importa: un movimiento puede llegar a la cuenta por `account_id`
 * (los intereses, por ejemplo) o por tipo vinculado (el traspaso de ahorro), y solo el
 * segundo se invierte, porque está registrado desde la cuenta de origen.
 */
export function accountDelta(mv: Movement, persp: AccountPerspective | null): number | null {
  if (!persp) return null
  if (mv.is_transfer) {
    if (mv.account_id === persp.accountId)      return Math.abs(mv.money)
    if (mv.from_account_id === persp.accountId) return -Math.abs(mv.money)
    return null
  }
  if (mv.account_id === persp.accountId) return mv.dinero
  if (persp.isMain && mv.account_id == null) return mv.dinero
  // Reparto entre huchas: a cada hucha le llega su parte; a la cuenta «sin repartir», el resto
  const part = mv.huchas?.find(h => h.account_id === persp.accountId)
  if (part) return part.money
  // Tipo vinculado: el backend calcula el saldo de estas cuentas sumando `money` en crudo
  // (accounts.py, rama de linked_account_id), así que aquí se usa el mismo criterio. Con un
  // subtipo del grupo Ahorro coincide con -dinero, pero si está en el grupo Ingreso no.
  if (mv.movement_type_id != null && persp.linkedTypeIds.has(mv.movement_type_id)) {
    return Math.round((mv.money - (mv.huchas ?? []).reduce((acc, h) => acc + h.money, 0)) * 100) / 100
  }
  return null
}

/**
 * Lo que el movimiento aporta al saldo de la cuenta, o null si no cuenta. Aplica el mismo
 * filtro que `_compute_balances` en el backend (no_count == False), de modo que cualquier
 * saldo reconstruido hacia atrás desde `account.balance` cuadra con él.
 */
export function balanceDelta(mv: Movement, persp: AccountPerspective | null): number | null {
  if (mv.no_count) return null
  return accountDelta(mv, persp)
}

/**
 * Importe a mostrar de un movimiento sin cuenta activa. Es `dinero`, salvo en la liquidación
 * de una tarjeta: su `dinero` es 0 para que no cuente como gasto (las compras ya contaron),
 * pero en pantalla debe verse lo que sale de la cuenta pagadora.
 */
export function displayAmount(mv: Movement): number {
  return mv.credit_cycle_end || isPlainTransfer(mv) ? -Math.abs(mv.money) : mv.dinero
}

/** Traspaso sin tipo (p. ej. entre huchas): no es gasto ni ingreso, solo cambia de cuenta. */
function isPlainTransfer(mv: Movement): boolean {
  return !!mv.is_transfer && mv.movement_type_id == null
}

/**
 * Liquidación de tarjeta vista fuera de sus cuentas: es un traspaso, no un gasto (las compras
 * ya contaron), así que se pinta neutra y sin signo. Desde la tarjeta o la cuenta pagadora
 * sí se ve como entrada o salida.
 */
export function isNeutralSettlement(mv: Movement, persp: AccountPerspective | null): boolean {
  return (!!mv.credit_cycle_end || isPlainTransfer(mv)) && accountDelta(mv, persp) === null
}

/** Importe a mostrar en un listado: desde la cuenta activa si aplica, si no el global. */
export function amountForAccount(mv: Movement, persp: AccountPerspective | null): number {
  return accountDelta(mv, persp) ?? displayAmount(mv)
}
