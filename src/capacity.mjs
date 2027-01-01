const num = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

export function nodeCapacity(state, nodeId, { excludeOrderId = null } = {}) {
  const node = (state.computeNodes || []).find((row) => row.id === nodeId);
  if (!node) return null;
  const instances = (state.instances || []).filter((row) => row.status !== 'deleted' && (row.status !== 'unclaimed' || row.pve?.vmid)
    && (row.pve?.nodeId ? row.pve.nodeId === nodeId : (row.node === nodeId || row.pve?.node === node?.pve?.nodeName)));
  const reservedOrders = (state.orders || []).filter((row) => (row.provisionNodeId || row.nodeId) === nodeId && row.id !== excludeOrderId
    && (['pending', 'provisioning'].includes(row.status) || (row.status === 'unpaid' && Date.parse(row.lockedUntil) > Date.now())));
  const used = { cpu: 0, memoryMB: 0, diskGB: 0 };
  for (const instance of instances) {
    used.cpu += num(instance.product?.cpu ?? instance.spec?.cpu);
    used.memoryMB += num(instance.product?.memory ?? instance.spec?.memory) * 1024;
    used.diskGB += num(instance.product?.disk ?? instance.spec?.disk) + num(instance.options?.dataDisk);
  }
  for (const order of reservedOrders) {
    if (order.type === '升降级订单') {
      if (order.status === 'provisioning') used.diskGB += num(order.reservedDiskGB);
      if (order.status === 'provisioning' && order.upgradeQuote && order.upgradeBaseline) {
        used.cpu += Math.max(0, order.upgradeQuote.target.cpu - order.upgradeQuote.current.cpu);
        used.memoryMB += Math.max(0, order.upgradeQuote.target.memory - order.upgradeQuote.current.memory) * 1024;
      }
      continue;
    }
    const remaining = Math.max(0, num(order.quantity, 1) - (order.instanceIds || []).filter(id => instances.some(row => row.id === id)).length);
    used.cpu += num(order.product?.cpu) * remaining;
    used.memoryMB += num(order.product?.memory) * 1024 * remaining;
    used.diskGB += (num(order.product?.disk) + num(order.options?.dataDisk)) * remaining;
  }
  const capacity = {
    cpu: Math.floor(num(node.capacity?.cpuBase) * num(node.capacity?.cpuOvercommit, 1)),
    memoryMB: Math.floor(num(node.capacity?.memMbBase) * num(node.capacity?.memOvercommit, 1)),
    diskGB: Math.floor(num(node.capacity?.diskGbBase)),
  };
  return { nodeId, capacity, used, available: { cpu: Math.max(0, capacity.cpu - used.cpu), memoryMB: Math.max(0, capacity.memoryMB - used.memoryMB), diskGB: Math.max(0, capacity.diskGB - used.diskGB) } };
}

export function canFitNode(state, nodeId, spec, options = {}) {
  const capacity = nodeCapacity(state, nodeId, options);
  if (!capacity) return false;
  return capacity.available.cpu >= num(spec.cpu, 1)
    && capacity.available.memoryMB >= num(spec.memoryMB ?? num(spec.memory) * 1024, 1024)
    && capacity.available.diskGB >= num(spec.diskGB ?? spec.disk, 1) + num(spec.dataDiskGB);
}
