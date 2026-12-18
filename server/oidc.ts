import * as client from 'openid-client';

export interface Identity {
  sub: string;
  email: string;
  name: string;
}
export interface Attempt {
  state: string;
  nonce: string;
  verifier: string;
}

/** The part of the sign-in that talks to Garmr; the HTTP layer takes it as a parameter so tests can fake it. */
export interface Oidc {
  start(): Promise<Attempt & { url: URL }>;
  finish(currentUrl: URL, attempt: Attempt): Promise<Identity>;
}

export function createOidc(options: {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Oidc {
  // Discovered on first use, not at startup, so this app boots even while Garmr is down.
  let discovered: Promise<client.Configuration> | undefined;
  const config = () =>
    (discovered ??= client
      .discovery(new URL(options.issuer), options.clientId, options.clientSecret)
      .catch((error) => {
        discovered = undefined;
        throw error;
      }));

  return {
    async start() {
      const cfg = await config();
      const verifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const url = client.buildAuthorizationUrl(cfg, {
        redirect_uri: options.redirectUri,
        scope: 'openid email profile',
        code_challenge: await client.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
        state,
        nonce,
      });
      return { url, state, nonce, verifier };
    },
    async finish(currentUrl, attempt) {
      const tokens = await client.authorizationCodeGrant(await config(), currentUrl, {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
      });
      const claims = tokens.claims();
      if (!claims?.sub || typeof claims['email'] !== 'string')
        throw new Error('Garmr sent no identity');
      return {
        sub: claims.sub,
        email: claims['email'],
        name: typeof claims['name'] === 'string' ? claims['name'] : claims['email'],
      };
    },
  };
}
