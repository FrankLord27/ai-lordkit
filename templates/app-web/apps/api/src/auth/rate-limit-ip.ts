import { isIPv6 } from 'node:net';

// Un cliente IPv6 suele controlar un /64 entero: contar por dirección le daría intentos ilimitados.
export function rateLimitIp(clientIp: string): string {
  const address = clientIp.split('%', 1)[0] ?? clientIp;
  if (!isIPv6(address)) return address;

  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1);
  const [head = '', tail] = canonical.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const zeros = Array<string>(8 - headGroups.length - tailGroups.length).fill('0');
  const groups = [...headGroups, ...zeros, ...tailGroups];

  if (groups.slice(0, 5).every((group) => group === '0') && groups[5] === 'ffff') {
    return groups.slice(6)
      .flatMap((group) => {
        const value = parseInt(group, 16);
        return [value >> 8, value & 0xff];
      })
      .join('.');
  }
  return `${groups.slice(0, 4).join(':')}::/64`;
}
