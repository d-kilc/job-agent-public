import { Duration, RemovalPolicy, Stack, type StackProps, Validations } from "aws-cdk-lib";
import {
  AccountRecovery,
  ManagedLoginVersion,
  Mfa,
  UserPool,
  type UserPoolDomain,
} from "aws-cdk-lib/aws-cognito";
import type { Construct } from "constructs";

/**
 * Login for the single user of the web app. No self sign-up: the one user is created by hand with
 * `aws cognito-idp admin-create-user` (docs/infrastructure.md). TOTP MFA is required.
 *
 * The OAuth client lives in the web stack, next to the CloudFront distribution whose URL it must
 * name as its callback (D-024).
 */
export class AuthStack extends Stack {
  readonly userPool: UserPool;
  /** The managed login page: `<prefix>.auth.<region>.amazoncognito.com`. */
  readonly domain: UserPoolDomain;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    this.userPool = new UserPool(this, "UserPool", {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      mfa: Mfa.REQUIRED,
      mfaSecondFactor: { otp: true, sms: false },
      passwordPolicy: {
        minLength: 14,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
        tempPasswordValidity: Duration.days(3),
      },
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // Cognito's hosted sign-in page (the newer "managed login"). The prefix must be unique per
    // region, so the account id is part of it; nothing personal.
    this.domain = this.userPool.addDomain("Domain", {
      cognitoDomain: { domainPrefix: `job-agent-${this.account}` },
      managedLoginVersion: ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });

    // Threat protection (COG3) needs the Plus feature plan (COG8), billed per active user. For one
    // invite-only user with TOTP MFA required, it adds cost and little protection.
    for (const id of ["AwsSolutions-COG3", "AwsSolutions-COG8"]) {
      Validations.of(this.userPool).acknowledge({
        id,
        reason:
          "Single invite-only user with required TOTP MFA; Plus plan threat protection is poor value.",
      });
    }
  }
}
