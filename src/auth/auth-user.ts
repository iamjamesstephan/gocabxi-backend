/** The signed-in user, loaded fresh on every request (never from token claims). */
export interface AuthUser {
  id: string;
  fullName: string;
  mobile: string;
  email: string | null;
  /** Role keys held, with the vendor each vendor-scoped role is tied to. */
  roles: { key: string; vendorId: string | null }[];
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
  }
}
