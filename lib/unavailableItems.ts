import { Alert } from 'react-native';

import type { CartItem } from '../context/CartContext';
import { getApiErrorCode, getApiErrorProductIds } from './apiClient';

const listNames = (lines: CartItem[]): string =>
  lines.length <= 3
    ? lines.map((l) => l.name).join(', ')
    : `${lines.slice(0, 2).map((l) => l.name).join(', ')} and ${lines.length - 2} more`;

/**
 * Checkout was refused because no open shop nearby sells some of the cart (the shop closed, or removed the item, after
 * it was added). It used to say "please try again", which could never work: now it names the items and offers to take
 * them out. False when `err` is something else.
 */
export function showUnavailableItems(err: unknown, cart: CartItem[], remove: (lines: CartItem[]) => void): boolean {
  if (getApiErrorCode(err) !== 'ITEMS_UNAVAILABLE') return false;
  const gone = new Set(getApiErrorProductIds(err));
  const lines = cart.filter((line) => gone.has(line.product_id));
  if (lines.length === 0) {
    const said = err instanceof Error ? err.message : 'Some items are not available.';
    Alert.alert('Not available right now', `${said}\n\nRemove them from your cart to place your order.`);
    return true;
  }
  const one = lines.length === 1;
  const next =
    lines.length === cart.length
      ? 'Try another address, or pick something else from shops near you.'
      : `Remove ${one ? 'it' : 'them'} to order the rest of your cart.`;
  Alert.alert('Not available right now', `No open shop near this address has ${listNames(lines)}.\n\n${next}`, [
    { text: 'Keep in cart', style: 'cancel' },
    { text: one ? 'Remove item' : 'Remove items', onPress: () => remove(lines) },
  ]);
  return true;
}
