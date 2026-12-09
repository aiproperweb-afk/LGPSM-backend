/** Reset gives email + password sign-in back to a Google-created account; names and passwords follow the shared form rules. */
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { User, Role, AuthProvider } from '../src/models/User';
import { authService } from '../src/services/auth.service';
import { generatePasswordResetToken, passwordFingerprint } from '../src/utils/token';
import { registerSchema, resetPasswordSchema } from '../src/validators/auth.validator';

jest.mock('../src/utils/email.provider', () => ({ sendEmail: jest.fn().mockResolvedValue(true) }));
jest.setTimeout(60000);
let mongo: MongoMemoryServer;
beforeAll(async () => { mongo = await MongoMemoryServer.create(); await mongoose.connect(mongo.getUri()); });
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });

it('a reset switches a Google-created account to email + password sign-in', async () => {
  const u: any = await User.create({ fullName: 'Goo Gle', email: 'g@x.com', role: Role.ORGANIZER, isActive: true, isEmailVerified: true, authProvider: AuthProvider.GOOGLE, passwordHash: 'old-hash' });
  const token = generatePasswordResetToken(String(u._id), u.role, u.passwordHash);
  await authService.resetPassword(token, 'Newpass@123');
  const after: any = await User.findById(u._id);
  expect(after.authProvider).toBe(AuthProvider.LOCAL);
  expect(passwordFingerprint(after.passwordHash)).not.toBe(passwordFingerprint('old-hash'));
});

describe('form rules', () => {
  const ok = { fullName: 'Rima  Sen', email: ' Rima@X.com ', password: 'Password@123' };
  it('tidies names and emails', () => {
    const r: any = registerSchema.safeParse(ok);
    expect(r.success).toBe(true);
    expect(r.data.fullName).toBe('Rima Sen');
    expect(r.data.email).toBe('rima@x.com');
  });
  it.each(['Rima123', '1234', '@@@'])('rejects the name %s', (fullName) => {
    expect(registerSchema.safeParse({ ...ok, fullName }).success).toBe(false);
  });
  it.each(['password123', 'PASSWORD@123', 'Password 123@', 'Pass@1'])('rejects the weak password %s', (password) => {
    expect(registerSchema.safeParse({ ...ok, password }).success).toBe(false);
    expect(resetPasswordSchema.safeParse({ token: 't', newPassword: password }).success).toBe(false);
  });
});
