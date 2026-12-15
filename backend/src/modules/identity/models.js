import mongoose from 'mongoose';
const { Schema, model, models } = mongoose;

const tenantSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 200 },
  slug: { type: String, required: true, lowercase: true, trim: true },
  status: { type: String, enum: ['active', 'suspended'], default: 'active', required: true },
}, { timestamps: true, strict: 'throw' });
tenantSchema.index({ slug: 1 }, { unique: true });

const userSchema = new Schema({
  email: { type: String, required: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  status: { type: String, enum: ['active', 'suspended'], default: 'active', required: true },
}, { timestamps: true, strict: 'throw' });
userSchema.index({ email: 1 }, { unique: true });

const membershipSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  status: { type: String, enum: ['active', 'revoked'], default: 'active', required: true },
  roleIds: [{ type: Schema.Types.ObjectId, ref: 'Role' }],
  departmentIds: [{ type: Schema.Types.ObjectId }],
}, { timestamps: true, strict: 'throw' });
membershipSchema.index({ tenantId: 1, userId: 1 }, { unique: true });

const roleSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true },
  name: { type: String, required: true, trim: true },
  permissions: [{ type: String, required: true }],
}, { timestamps: true, strict: 'throw' });
roleSchema.index({ tenantId: 1, name: 1 }, { unique: true });

const sessionSchema = new Schema({
  tokenHash: { type: String, required: true, unique: true, select: false },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  membershipId: { type: Schema.Types.ObjectId, ref: 'Membership', required: true },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
  revokedAt: { type: Date, default: null },
}, { timestamps: true, strict: 'throw' });

const auditEventSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant' },
  actorUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  action: { type: String, required: true },
  resourceType: { type: String, required: true },
  resourceId: String,
  outcome: { type: String, enum: ['success', 'denied', 'failure'], required: true },
  occurredAt: { type: Date, required: true, default: Date.now },
  metadata: Schema.Types.Mixed,
}, { timestamps: false, strict: 'throw' });
auditEventSchema.index({ tenantId: 1, occurredAt: -1 });

export const Tenant = models.Tenant ?? model('Tenant', tenantSchema);
export const User = models.User ?? model('User', userSchema);
export const Membership = models.Membership ?? model('Membership', membershipSchema);
export const Role = models.Role ?? model('Role', roleSchema);
export const UserSession = models.UserSession ?? model('UserSession', sessionSchema);
export const AuditEvent = models.AuditEvent ?? model('AuditEvent', auditEventSchema);