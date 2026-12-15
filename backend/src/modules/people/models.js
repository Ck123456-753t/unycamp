import mongoose from 'mongoose';
const { Schema, model, models } = mongoose;

const departmentSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  code: { type: String, required: true, trim: true, uppercase: true, maxlength: 32 },
  parentId: { type: Schema.Types.ObjectId, ref: 'Department', default: null },
  status: { type: String, enum: ['active', 'inactive'], default: 'active', required: true },
}, { timestamps: true, strict: 'throw' });
departmentSchema.index({ tenantId: 1, code: 1 }, { unique: true });
departmentSchema.index({ tenantId: 1, parentId: 1, name: 1 });

const positionSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  departmentId: { type: Schema.Types.ObjectId, ref: 'Department', required: true },
  title: { type: String, required: true, trim: true, maxlength: 160 },
  code: { type: String, required: true, trim: true, uppercase: true, maxlength: 40 },
  description: { type: String, trim: true, maxlength: 1000 },
  status: { type: String, enum: ['active', 'inactive'], default: 'active', required: true },
  headcount: { type: Number, min: 1, default: 1, required: true },
}, { timestamps: true, strict: 'throw' });
positionSchema.index({ tenantId: 1, code: 1 }, { unique: true });
positionSchema.index({ tenantId: 1, departmentId: 1, status: 1 });

const employeeSchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  employeeNumber: { type: String, required: true, trim: true, uppercase: true, maxlength: 40 },
  firstName: { type: String, required: true, trim: true, maxlength: 100 },
  lastName: { type: String, required: true, trim: true, maxlength: 100 },
  workEmail: { type: String, lowercase: true, trim: true, maxlength: 254 },
  departmentId: { type: Schema.Types.ObjectId, ref: 'Department', required: true },
  positionId: { type: Schema.Types.ObjectId, ref: 'Position' },
  jobTitle: { type: String, required: true, trim: true, maxlength: 160 },
  employmentType: { type: String, enum: ['permanent', 'fixed_term', 'temporary', 'part_time', 'consultancy'], required: true },
  status: { type: String, enum: ['active', 'inactive'], default: 'active', required: true },
  hiredAt: { type: Date, required: true },
}, { timestamps: true, strict: 'throw' });
employeeSchema.index({ tenantId: 1, employeeNumber: 1 }, { unique: true });
employeeSchema.index({ tenantId: 1, departmentId: 1, status: 1 });
employeeSchema.index({ tenantId: 1, lastName: 1, firstName: 1 });

const employmentHistorySchema = new Schema({
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true, index: true },
  eventType: { type: String, enum: ['appointment', 'promotion', 'transfer', 'position_change', 'employment_type_change', 'status_change', 'profile_change', 'archive'], required: true },
  effectiveAt: { type: Date, required: true },
  actorUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  previous: { type: Schema.Types.Mixed },
  current: { type: Schema.Types.Mixed, required: true },
  note: { type: String, trim: true, maxlength: 1000 },
}, { timestamps: true, strict: 'throw' });
employmentHistorySchema.index({ tenantId: 1, employeeId: 1, effectiveAt: -1, createdAt: -1 });

export const Department = models.Department ?? model('Department', departmentSchema);
export const Position = models.Position ?? model('Position', positionSchema);
export const Employee = models.Employee ?? model('Employee', employeeSchema);
export const EmploymentHistory = models.EmploymentHistory ?? model('EmploymentHistory', employmentHistorySchema);