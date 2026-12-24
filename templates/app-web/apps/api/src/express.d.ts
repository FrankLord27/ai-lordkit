import 'express';

declare global {
  namespace Express {
    interface Request {
      authenticatedUserId?: string;
      authenticatedUserRole?: 'USER' | 'ADMIN';
      sessionFamilyId?: string;
      /** La sesión se abrió con el segundo paso y la cuenta lo sigue teniendo activo. */
      mfaVerified?: boolean;
    }
  }
}

export {};
