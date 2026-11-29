import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { createSecretKey } from 'crypto';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService } from '../application/auth.service';
import { AccessTokenClaims, AuthUser } from '../domain/auth-user';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly auth: AuthService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // A KeyObject: with a string, jsonwebtoken first tries (and fails) to parse it as a public
      // key on every request.
      secretOrKey: createSecretKey(
        Buffer.from(config.getOrThrow<string>('jwt.secret')),
      ) as unknown as string,
    });
  }

  /** Rejects tokens of accounts that no longer exist. */
  async validate(claims: AccessTokenClaims): Promise<AuthUser> {
    const user = await this.auth.getUser(claims.sub);
    if (!user) {
      throw new UnauthorizedException('Invalid or expired token');
    }
    return user;
  }
}
