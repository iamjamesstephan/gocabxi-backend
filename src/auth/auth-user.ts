/** The signed-in user, loaded fresh on every request (never from token claims). */
export interface AuthUser {
  id: string;
  fullName: string;
  mobile: string;
  email: string | null;
  /** Roles held, with the vendor each vendor-scoped role is tied to. */
  roles: {
    key: string;
    scope: 'platform' | 'vendor' | 'driver' | 'customer';
    vendorId: string | null;
  }[];
}

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: AuthUser;
  }
}
