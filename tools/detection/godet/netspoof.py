"""Spoofable client identifiers, generated from reserved address space only.

The safe formulation of "IP spoofing" for detector testing is a generator that
*cannot* produce an address belonging to a real network. Every address here comes
from IANA-reserved ranges that are guaranteed unallocated for public use:

    192.0.2.0/24    RFC 5737  TEST-NET-1  (documentation)
    198.51.100.0/24 RFC 5737  TEST-NET-2  (documentation)
    203.0.113.0/24  RFC 5737  TEST-NET-3  (documentation)
    100.64.0.0/10   RFC 6598  shared address space (CGNAT)
    2001:db8::/32   RFC 3849  documentation

So a run of this generator is inert by construction: the addresses do not route,
are not allocated to anyone, and cannot be attributed to a real person. What it
*does* buy you is the thing a real evasion campaign would need — an unbounded
supply of distinct source addresses to rotate through, so you can measure whether
your device/IP-based features degrade when an attacker rotates identities. A
detector that only catches multi-account fraud because every account shares one IP
is not actually a detector, and this is how you find that out.

Pair it with `adversarial.replay_attempts` for the negative test that proves our
own session binding rejects a mismatched client.
"""

from __future__ import annotations

import ipaddress
import random
from dataclasses import dataclass

# name -> network. All IANA-reserved; none is routable on the public internet.
RESERVED_BLOCKS: dict[str, str] = {
    "test-net-1": "192.0.2.0/24",
    "test-net-2": "198.51.100.0/24",
    "test-net-3": "203.0.113.0/24",
    "cgnat": "100.64.0.0/10",
    "test-net-v6": "2001:db8::/32",
}

RESERVED_NETWORKS = {name: ipaddress.ip_network(cidr) for name, cidr in RESERVED_BLOCKS.items()}


def is_reserved(address: str) -> bool:
    """True only for address space that cannot belong to a real user."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return False
    return any(ip in net for net in RESERVED_NETWORKS.values())


def _random_in(net: ipaddress.IPv4Network | ipaddress.IPv6Network, rng: random.Random) -> str:
    """Uniform-ish draw from a network, skipping network and broadcast addrs."""
    if net.version == 4:
        low, high = int(net.network_address) + 2, int(net.broadcast_address) - 1
    else:
        low, high = int(net.network_address) + 1, int(net.broadcast_address)
    return str(ipaddress.ip_address(rng.randint(low, high)))


def spoofed_address(
    block: str | None = None,
    seed: int | None = None,
) -> str:
    """One spoofable client address from reserved space."""
    if block is not None and block not in RESERVED_NETWORKS:
        raise ValueError(f"unknown reserved block {block!r}; choose from {sorted(RESERVED_NETWORKS)}")
    rng = random.Random(seed) if seed is not None else random
    name = block or rng.choice(sorted(RESERVED_NETWORKS))
    return _random_in(RESERVED_NETWORKS[name], rng)


def spoofed_pool(size: int, block: str | None = None, seed: int | None = None) -> list[str]:
    """`size` distinct spoofable addresses.

    Distinctness matters: an attacker who registers N accounts behind N addresses
    defeats any "many accounts share one IP" rule, so the pool must not collapse
    onto a handful of addresses.
    """
    if size <= 0:
        return []
    rng = random.Random(seed) if seed is not None else random
    name = block or rng.choice(sorted(RESERVED_NETWORKS))
    net = RESERVED_NETWORKS[name]
    capacity = int(net.num_addresses) - (4 if net.version == 4 else 1)
    if size > capacity:
        raise ValueError(f"{size} addresses requested exceeds reserved block {RESERVED_BLOCKS[name]}")
    seen: set[str] = set()
    for _ in range(size * 4):
        if len(seen) >= size:
            break
        seen.add(_random_in(net, rng))
    return sorted(seen)


# User agents. Kept to a small set of obvious tool identities: the point is not
# to impersonate a specific real browser build, it is to hold UA constant while
# rotating the address, and vice versa.
TOOL_USER_AGENTS = (
    "python-requests/2.32.3",
    "curl/8.5.0",
    "go-http-client/2.0",
    "okhttp/4.12.0",
    "python-httpx/0.27.0",
)


@dataclass(frozen=True)
class SpoofedClient:
    """One attacker-controlled client identity, address drawn from reserved space."""

    address: str
    user_agent: str
    block: str

    def headers(self, token: str = "") -> dict[str, str]:
        """Request headers as a rotating attacker would present them."""
        headers = {
            "user-agent": self.user_agent,
            "x-forwarded-for": self.address,
            "x-real-ip": self.address,
        }
        if token:
            headers["authorization"] = f"Bearer {token}"
        return headers

    @property
    def is_ipv6(self) -> bool:
        return ipaddress.ip_address(self.address).version == 6


def spoofed_clients(
    size: int,
    block: str | None = None,
    seed: int | None = None,
) -> list[SpoofedClient]:
    """A rotating fleet of spoofed clients, one address each."""
    addresses = spoofed_pool(size, block=block, seed=seed)
    # label each client with the block it actually came from, rather than
    # assuming the caller's block when none was given
    return [
        SpoofedClient(
            address=addr,
            user_agent=TOOL_USER_AGENTS[i % len(TOOL_USER_AGENTS)],
            block=block or _block_of(addr),
        )
        for i, addr in enumerate(addresses)
    ]


def _block_of(address: str) -> str:
    ip = ipaddress.ip_address(address)
    for name, net in RESERVED_NETWORKS.items():
        if ip in net:
            return name
    return "unknown"


def assert_reserved(clients: list[SpoofedClient]) -> None:
    """Refuse a fleet that somehow contains a real-world address.

    Belt and braces: the generator only draws from reserved blocks, and this
    asserts it, so a future edit to RESERVED_BLOCKS cannot quietly start emitting
    routable addresses.
    """
    bad = [c.address for c in clients if not is_reserved(c.address)]
    if bad:
        raise ValueError(
            f"refusing spoofed fleet containing non-reserved address(es) {bad[:3]}: "
            "synthetic client addresses must stay inside IANA-reserved space"
        )


def header_chain(client: SpoofedClient, hops: list[str]) -> dict[str, str]:
    """Build an X-Forwarded-For chain the way a proxy appends to it.

    The last-hop entry is what a gateway should trust; everything before it is
    attacker-controlled. This lets you verify the gateway reads the *correct*
    position in the chain rather than trusting the leftmost value, which is the
    actual bug this feature exists to catch.
    """
    chain = hops + [client.address]
    headers = client.headers()
    headers["x-forwarded-for"] = ", ".join(chain)
    return headers
