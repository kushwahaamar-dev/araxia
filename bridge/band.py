"""Read heart-rate packets from the band over Bluetooth. Only imported in live mode."""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncGenerator

from bleak import BleakClient, BleakScanner
from bleak.backends.device import BLEDevice

from bridge.hrs import HR_MEASUREMENT, DecodeError, decode
from bridge.samples import Sample

CONNECT_TIMEOUT_S = 15.0


async def _one_connection(device: BLEDevice) -> AsyncGenerator[Sample]:
    queue: asyncio.Queue[Sample | None] = asyncio.Queue()

    def on_data(_sender: object, data: bytearray) -> None:
        try:
            bpm = decode(bytes(data)).bpm
        except DecodeError as exc:
            print(f"bridge: ignoring a packet that does not decode: {exc}", flush=True)
            return
        queue.put_nowait(Sample(time.monotonic(), bpm))

    def on_disconnect(_client: BleakClient) -> None:
        queue.put_nowait(None)

    async with BleakClient(device, timeout=CONNECT_TIMEOUT_S, disconnected_callback=on_disconnect) as client:
        await client.start_notify(HR_MEASUREMENT, on_data)
        print("bridge: connected", flush=True)
        while (item := await queue.get()) is not None:
            yield item


async def samples(address: str) -> AsyncGenerator[Sample | None]:
    """Yield packets; yield None at each disconnect. Reconnects until cancelled."""
    while True:
        device = await BleakScanner.find_device_by_address(address, timeout=CONNECT_TIMEOUT_S)
        if device is None:
            print("bridge: band not advertising (is it on a wrist, and is Share heart rate on?)", flush=True)
            yield None
            await asyncio.sleep(2.0)
            continue
        try:
            async for sample in _one_connection(device):
                yield sample
        except Exception as exc:  # the Bluetooth stacks raise many types; every one means retry
            print(f"bridge: connection error: {exc}", flush=True)
        yield None
        await asyncio.sleep(1.0)
