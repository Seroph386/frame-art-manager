import type { ProviderGateway } from './provider-gateway.ts';

export type ProviderStatus = ReturnType<ProviderGateway['status']>;

/** Describe observed state, not a promise of live connectivity. */
export function providerStatusLabel(status:ProviderStatus,now=Date.now()):string{
  if(!status.configured)return 'Setup required';
  if(!status.settings.enabled)return 'Disabled';
  if(status.blocked)return 'Access paused (HTTP 403)';
  if(status.cooldownUntil>now)return 'Cooling down';
  return status.lastSuccess?'Enabled · previously connected':'Enabled · not tested';
}

export function canTestProvider(status:ProviderStatus,now=Date.now()):boolean{
  return status.configured&&status.settings.enabled&&!status.blocked&&status.cooldownUntil<=now;
}
export function providerTotals(items:ProviderStatus[]){
  return {enabled:items.filter(p=>p.settings.enabled&&p.configured).length,total:items.length,
    cacheBytes:items.reduce((sum,p)=>sum+p.cache.bytes,0),
    cacheLimitMiB:items.reduce((sum,p)=>sum+p.cache.limitMiB,0)};
}
