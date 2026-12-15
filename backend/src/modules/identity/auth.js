import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { env } from '../../config/env.js';
import { Membership, Role, Tenant, User, UserSession } from './models.js';
import { createSessionToken, hashSessionToken, parseCookies, serializeClearedCookie, serializeSessionCookie } from './security.js';

const secureCookie = env.NODE_ENV === 'production';
const sessionSeconds = env.SESSION_TTL_HOURS * 60 * 60;

export async function login(email, password, tenantSlug) {
  const user = await User.findOne({ email: email.toLowerCase().trim(), status: 'active' }).select('+passwordHash');
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) return null;

  const memberships = await Membership.find({ userId: user._id, status: 'active' }).select('_id tenantId');
  let membership = memberships[0];
  if (tenantSlug) {
    const selectedTenant = await Tenant.findOne({ slug: tenantSlug.toLowerCase().trim(), status: 'active' }).select('_id');
    membership = memberships.find((candidate) => String(candidate.tenantId) === String(selectedTenant?._id));
    if (!membership) return null;
  } else if (memberships.length !== 1) {
    return { requiresTenantSelection: memberships.length > 1 };
  }
  if (!membership) return null;
  const tenant = await Tenant.findOne({ _id: membership.tenantId, status: 'active' }).select('_id');
  if (!tenant) return null;

  const token = createSessionToken();
  await UserSession.create({ tokenHash: hashSessionToken(token), userId: user._id, membershipId: membership._id, expiresAt: new Date(Date.now() + sessionSeconds * 1000) });
  return { token, userId: String(user._id), tenantId: String(tenant._id) };
}

export function setSessionCookie(response, token) {
  response.setHeader('Set-Cookie', serializeSessionCookie(env.SESSION_COOKIE_NAME, token, sessionSeconds, secureCookie));
}

export function clearSessionCookie(response) {
  response.setHeader('Set-Cookie', serializeClearedCookie(env.SESSION_COOKIE_NAME, secureCookie));
}

export async function requireAuth(request, response, next) {
  try {
    const token = parseCookies(request.headers.cookie)[env.SESSION_COOKIE_NAME];
    if (!token) return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });
    const session = await UserSession.findOne({ tokenHash: hashSessionToken(token), revokedAt: null, expiresAt: { $gt: new Date() } });
    if (!session) return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });

    const [user, membership] = await Promise.all([
      User.findOne({ _id: session.userId, status: 'active' }).select('_id'),
      Membership.findOne({ _id: session.membershipId, userId: session.userId, status: 'active' }),
    ]);
    if (!user || !membership) return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });
    const tenant = await Tenant.findOne({ _id: membership.tenantId, status: 'active' }).select('_id');
    if (!tenant) return response.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });
    const roles = await Role.find({ _id: { $in: membership.roleIds }, tenantId: tenant._id }).select('permissions');
    request.auth = {
      userId: String(user._id), tenantId: String(tenant._id), membershipId: String(membership._id),
      permissions: new Set(roles.flatMap((role) => role.permissions)), departmentIds: membership.departmentIds.map(String),
    };
    return next();
  } catch (error) { return next(error); }
}

export function requirePermission(permission) {
  return (request, response, next) => {
    if (!request.auth || (!request.auth.permissions.has(permission) && !request.auth.permissions.has('*'))) {
      return response.status(403).json({ error: { code: 'FORBIDDEN', message: 'Insufficient permission' } });
    }
    return next();
  };
}

export async function revokeCurrentSession(request) {
  const token = parseCookies(request.headers.cookie)[env.SESSION_COOKIE_NAME];
  if (token) await UserSession.updateOne({ tokenHash: hashSessionToken(token), revokedAt: null }, { $set: { revokedAt: new Date() } });
}

// Internal function only; no public signup/provisioning endpoint is registered.
export async function provisionInitialTenant({ tenantName, tenantSlug, adminEmail, password }) {
  tenantName = tenantName.trim();
  tenantSlug = tenantSlug.toLowerCase().trim();
  adminEmail = adminEmail.toLowerCase().trim();
  if (!tenantName || !/^[a-z0-9-]{3,63}$/.test(tenantSlug) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)) throw new Error('Invalid tenant or administrator details');
  if (password.length < 12) throw new Error('Initial administrator password must be at least 12 characters');
  const passwordHash = await bcrypt.hash(password, 12);
  const mongoSession = await mongoose.startSession();
  try {
    let created;
    await mongoSession.withTransaction(async () => {
      const [tenant] = await Tenant.create([{ name: tenantName, slug: tenantSlug }], { session: mongoSession });
      const [user] = await User.create([{ email: adminEmail, passwordHash }], { session: mongoSession });
      const [role] = await Role.create([{ tenantId: tenant._id, name: 'University HR Administrator', permissions: ['employees.view', 'employees.view.all', 'employees.create', 'employees.update', 'employees.archive', 'organization.manage', 'recruitment.manage', 'recruitment.manage.all', 'recruitment.review', 'contracts.view', 'contracts.manage', 'documents.view', 'documents.upload', 'documents.sensitive.view', 'documents.verify', 'users.manage', 'roles.manage', 'settings.manage', 'audit.view'] }], { session: mongoSession });
      await Membership.create([{ tenantId: tenant._id, userId: user._id, roleIds: [role._id], departmentIds: [] }], { session: mongoSession });
      created = { tenantId: String(tenant._id), userId: String(user._id) };
    });
    if (!created) throw new Error('Tenant provisioning did not complete');
    return created;
  } finally { await mongoSession.endSession(); }
}