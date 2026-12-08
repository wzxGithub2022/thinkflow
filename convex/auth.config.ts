const issuer = process.env.CLERK_JWT_ISSUER_DOMAIN

if (!issuer) {
  throw new Error('Set CLERK_JWT_ISSUER_DOMAIN in this Convex deployment before deploying the functions.')
}

export default {
  providers: [{ domain: issuer, applicationID: 'convex' }],
}
