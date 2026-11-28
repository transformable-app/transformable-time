import { z } from 'zod';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BlockList, isIP } from 'node:net';
import { categories, type Settings, type Category, type Rule, type Estimate } from './types.js';
export const allowanceSchema = z
  .object({
    mode: z.enum(['fixed', 'percent']),
    value: z.number().min(0).max(1000),
    minimum: z.number().min(0).max(100),
  })
  .strict();
export const ruleSchema = z
  .object({
    implementation: z.number().min(0).max(1000),
    testing: allowanceSchema,
    deployment: allowanceSchema,
  })
  .strict();
export const authorEmailsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(320)
      .regex(/^[^\r\n\0]+$/)
      .transform((v) => v.toLowerCase()),
  )
  .max(100)
  .transform((v) => [...new Set(v)]);
export function normalizeBaseUrl(value: string) {
  const url = new URL(value.trim());
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Use an HTTP(S) base URL without credentials, query, or fragment.');
  url.pathname = url.pathname.replace(/\/+$/, '') || '/v1';
  return url.href.replace(/\/$/, '');
}
const localAddresses = new BlockList();
for (const [address, prefix] of [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['169.254.0.0', 16],
] as const)
  localAddresses.addSubnet(address, prefix, 'ipv4');
localAddresses.addAddress('::1', 'ipv6');
localAddresses.addSubnet('fc00::', 7, 'ipv6');
localAddresses.addSubnet('fe80::', 10, 'ipv6');
export function isLocal(value: string) {
  const hostname = new URL(value).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (hostname === 'localhost' || hostname.endsWith('.local')) return true;
  const family = isIP(hostname);
  return family !== 0 && localAddresses.check(hostname, family === 4 ? 'ipv4' : 'ipv6');
}
export const settingsSchema = z
  .object({
    theme: z.enum(['light', 'dark']).default('light'),
    roots: z.array(z.string().min(1).max(4096)).max(50),
    depth: z.number().int().min(0).max(12),
    historyMonths: z.number().int().min(1).max(120).default(3),
    defaultAuthors: authorEmailsSchema.default([]),
    timezone: z.string().refine((v) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: v });
        return true;
      } catch {
        return false;
      }
    }, 'Invalid timezone'),
    schedule: z
      .object({
        enabled: z.boolean(),
        hour: z.number().int().min(0).max(23),
        minute: z.number().int().min(0).max(59),
        weekdays: z.array(z.number().int().min(1).max(7)).max(7),
      })
      .strict(),
    rules: z.record(z.enum(categories), ruleSchema),
    ai: z
      .object({
        enabled: z.boolean(),
        baseUrl: z.string().transform(normalizeBaseUrl),
        model: z.string().max(300),
        remoteAllowed: z.boolean(),
        autoPropose: z.boolean(),
      })
      .strict(),
  })
  .strict();
export const initialRules = Object.fromEntries(
  Object.entries({
    dependencies: 0.65,
    'small-ui': 1,
    'ui-feature': 3,
    backend: 3,
    integration: 3.5,
    bugfix: 1.25,
    documentation: 0.5,
    setup: 2,
    testing: 1,
    deployment: 1,
    maintenance: 1,
  }).map(([k, v]) => [
    k,
    {
      implementation: v,
      testing: { mode: 'percent', value: 25, minimum: 0.25 },
      deployment: { mode: 'fixed', value: 0.25, minimum: 0 },
    },
  ]),
) as Record<Category, Rule>;
export function defaults(): Settings {
  const projects = join(homedir(), 'Projects');
  return {
    theme: 'light',
    roots: existsSync(projects) ? [projects] : [],
    depth: 3,
    historyMonths: 3,
    defaultAuthors: [],
    timezone: 'America/New_York',
    schedule: { enabled: true, hour: 6, minute: 0, weekdays: [1, 2, 3, 4, 5] },
    rules: structuredClone(initialRules),
    ai: {
      enabled: false,
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: '',
      remoteAllowed: false,
      autoPropose: false,
    },
  };
}
export function estimate(rule: Rule, source = 'rules'): Estimate {
  const calc = (a: Rule['testing']) =>
    Math.max(a.minimum, a.mode === 'fixed' ? a.value : (rule.implementation * a.value) / 100);
  const testing = calc(rule.testing),
    deployment = calc(rule.deployment);
  return {
    implementation: rule.implementation,
    testing,
    deployment,
    rounded: Math.ceil(rule.implementation + testing + deployment),
    override: null,
    source,
    version: 'scope-v1',
    rationale:
      'Category preset with separate validation and deployment allowances. Git timestamps and line counts are not time measurements.',
  };
}
export const hours = (t: { estimate: Estimate }) => t.estimate.override ?? t.estimate.rounded;
