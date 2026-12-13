// Minimal STM32H750 DfuSe WebUSB flasher for Electro-Smith Daisy Seed (Internal Flash 0x08000000)
const DFU_DNLOAD = 1;
const DFU_GETSTATUS = 3;
const DFU_CLRSTATUS = 4;
const DFU_ABORT = 6;
const STATE_DFU_IDLE = 2;
const STATE_DFU_DNLOAD_IDLE = 5;
const STATE_DFU_ERROR = 10;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getStatus(dev, intf) {
  const res = await dev.controlTransferIn({
    requestType: 'class',
    recipient: 'interface',
    request: DFU_GETSTATUS,
    value: 0,
    index: intf,
  }, 6);
  if (res.status !== 'ok' || !res.data || res.data.byteLength < 6) {
    throw new Error('DFU_GETSTATUS failed');
  }
  const d = res.data;
  return {
    status: d.getUint8(0),
    pollTimeout: d.getUint8(1) | (d.getUint8(2) << 8) | (d.getUint8(3) << 16),
    state: d.getUint8(4),
  };
}

async function clearStatus(dev, intf) {
  await dev.controlTransferOut({
    requestType: 'class',
    recipient: 'interface',
    request: DFU_CLRSTATUS,
    value: 0,
    index: intf,
  });
}

async function abortDfu(dev, intf) {
  await dev.controlTransferOut({
    requestType: 'class',
    recipient: 'interface',
    request: DFU_ABORT,
    value: 0,
    index: intf,
  });
}

async function dnload(dev, intf, wValue, data) {
  const res = await dev.controlTransferOut({
    requestType: 'class',
    recipient: 'interface',
    request: DFU_DNLOAD,
    value: wValue,
    index: intf,
  }, data);
  if (res.status !== 'ok') throw new Error(`DFU_DNLOAD failed (block ${wValue})`);
}

async function pollUntilIdle(dev, intf) {
  for (let i = 0; i < 120; i++) {
    const st = await getStatus(dev, intf);
    if (st.state === STATE_DFU_ERROR) {
      throw new Error(`DFU device error (status ${st.status})`);
    }
    if (st.state === STATE_DFU_DNLOAD_IDLE || st.state === STATE_DFU_IDLE) {
      return st;
    }
    await sleep(Math.max(10, Math.min(250, st.pollTimeout || 20)));
  }
  throw new Error('DFU poll timeout');
}

function addrPayload(cmd, addr) {
  const buf = new Uint8Array(5);
  buf[0] = cmd;
  buf[1] = addr & 0xff;
  buf[2] = (addr >>> 8) & 0xff;
  buf[3] = (addr >>> 16) & 0xff;
  buf[4] = (addr >>> 24) & 0xff;
  return buf;
}

export function isWebUsbSupported() {
  return typeof navigator !== 'undefined' && Boolean(navigator.usb);
}

export async function flashDaisyInternalFlash(binArrayBuffer, onProgress = () => {}) {
  if (!isWebUsbSupported()) {
    throw new Error('WebUSB requires Chrome or Edge.');
  }
  const firmware = new Uint8Array(binArrayBuffer);
  if (firmware.byteLength === 0 || firmware.byteLength > 131072) {
    throw new Error(`Invalid firmware size (${firmware.byteLength} B).`);
  }

  onProgress('Select "DFU in FS Mode"…', 0);
  const dev = await navigator.usb.requestDevice({
    filters: [{ vendorId: 0x0483, productId: 0xdf11 }],
  });

  const intf = 0;
  try {
    await dev.open();
    if (!dev.configuration) await dev.selectConfiguration(1);
    await dev.claimInterface(intf);
    await dev.selectAlternateInterface(intf, 0); // Alt 0 = @Internal Flash 0x08000000

    let st = await getStatus(dev, intf);
    if (st.state === STATE_DFU_ERROR) {
      await clearStatus(dev, intf);
      st = await getStatus(dev, intf);
    }
    if (st.state !== STATE_DFU_IDLE) {
      await abortDfu(dev, intf);
      await pollUntilIdle(dev, intf);
    }

    // 1. Erase 128 KB internal flash sector at 0x08000000
    onProgress('Erasing internal flash…', 0.05);
    await dnload(dev, intf, 0, addrPayload(0x41, 0x08000000));
    await pollUntilIdle(dev, intf);

    // 2. Set write address pointer to 0x08000000
    await dnload(dev, intf, 0, addrPayload(0x21, 0x08000000));
    await pollUntilIdle(dev, intf);

    // 3. Stream firmware in 1024-byte blocks (wValue = 2 + blockIndex), padded to 32-byte H7 flash words
    const xferSize = 1024;
    const totalBlocks = Math.ceil(firmware.byteLength / xferSize);
    for (let block = 0; block < totalBlocks; block++) {
      const start = block * xferSize;
      const end = Math.min(firmware.byteLength, start + xferSize);
      const rawLen = end - start;
      const alignedLen = (rawLen + 31) & ~31;
      let chunk;
      if (alignedLen === rawLen) {
        chunk = firmware.subarray(start, end);
      } else {
        chunk = new Uint8Array(alignedLen);
        chunk.fill(0xff);
        chunk.set(firmware.subarray(start, end), 0);
      }
      await dnload(dev, intf, 2 + block, chunk);
      await pollUntilIdle(dev, intf);
      const pct = 0.08 + 0.88 * ((block + 1) / totalBlocks);
      onProgress(`Flashing… ${Math.round(pct * 100)}%`, pct);
    }

    // 4. Leave DFU & reboot into TouchBends
    onProgress('Rebooting TouchBends…', 0.98);
    try {
      await dnload(dev, intf, 0, new Uint8Array(0));
      await getStatus(dev, intf);
    } catch {
      // Expected USB disconnect as the Daisy Seed immediately reboots into TouchBends
    }
    onProgress('Updated! Rebooting…', 1.0);
  } finally {
    try { await dev.close(); } catch {}
  }
}
