# Pensieve onboarding staging (temporary, isolated)

This CloudFormation path deliberately does not reuse the production Terraform state, Cognito domain or production GitHub OIDC/deploy role. It is for auth/invitation smoke tests and synthetic data only. No custom DNS, VPC/NAT, permanent worker scheduling or production secrets. The runtime code is the exact CI artifact from an independently verified commit.

## Provision

1. Select a tested release SHA and retrieve the **pensieve-aws-lambda** artifact from its successful AWS serverless workflow. Verify the downloaded outer archive against the GitHub artifact's digest; unpack its inner `pensieve-aws.zip` and compute SHA-256.
2. Validate `artifact-stack.json` using the AWS CloudFormation service and your approved local linter/compliance checks. Create and inspect an **add-only** CREATE change set named `pensieve-onboarding-stage-artifacts` in us-east-1, then execute it. The output is the private encrypted artifact bucket.
3. Upload the inner ZIP under `<release-sha>/pensieve-aws.zip` using a TLS upload and verify exact size + checksum against the local file. Artifact objects expire after seven days.
4. Create a new SecureString with a cryptographically random value at `/pensieve/onboarding-stage/owner-token` (do not retrieve or print it; no production token reuse). This parameter is not stored in CloudFormation state, and IAM is scoped exactly to it.
5. Validate `template.json` and create a CREATE change set named `pensieve-onboarding-stage`. Inputs: artifact bucket, artifact key, approved **FixtureEmails** (comma-separated; never an arbitrary user list), account-verified SES identity ARN for `mail.doctorew.com`, sender `share@mail.doctorew.com`, and the staging parameter path. Named IAM capability is needed only for two new staging roles; inspect that every resource change is an **Add** and the names/data scopes are staging-only. Do not modify existing IAM roles, production SES identity or production state.
6. Execute only the reviewed staging change set. The `PublicUrl` output is the staging HTTP API URL. Wait for `CREATE_COMPLETE` before testing.

State and resources are independent CloudFormation stacks. Lambda uses ARM64 nodejs24.x with the exact CI ZIP. Runtime SES permission limits sender and all recipients to the fixture allowlist; Cognito PreSignUp rejects emails outside that allowlist and **does not auto-confirm or auto-verify**. Actual OTP/password and verified email still required. Cognito sends verification email through the existing SES verified identity without changing its configuration.

## Smoke plan

- GET `PublicUrl/health`, root, `/api/team/signin-options` and `/invite-qr.js`.
- In separate browser contexts, use only operator-authorized test inboxes. Signup at `/auth/signup`, complete the real hosted verification, then sign in. Never ask for password or OTP in a log or paste invitation fragments into chat.
- As fixture owner, create a throwaway shared pool, invite a second fixture account with reader role, and send email once. Verify delivered link equals copy/QR authority. Open as recipient, confirm no membership before explicit acceptance, accept and verify reader role and correct pool. Verify replay denial; create/copy a separate invitation, revoke it and verify denial. Check wrong-account invitation fails without consuming it. Check sign-out/re-authentication.
- This staging environment exercises ongoing pool invitations, not asynchronous repository indexing or snapshot email delivery: **there is deliberately no worker/schedule.** Use isolated CI to cover worker semantics. Do not put production data into staging.
- Only after staging outcomes have been documented, review production separately. Do not merge or advance `deploy/aws` as part of this procedure.

## Cost and teardown

On-demand DynamoDB with 20 read/20 write request unit caps, Lambda reserved concurrency 2 (not provisioned concurrency), 5 rps API cap, log retention 3 days, snapshot object expiration 3 days, artifact expiration 7 days. Actual request, storage, Cognito, SES and vector charges are possible; this is not a hard budget cap. The stack has no paid always-on compute.

When the operator approves teardown, delete only synthetic staging resources. Empty the stage **snapshot** bucket, delete any staging vector entries if present, then delete the staging application stack and wait for completion. Remove only the named staging SecureString, then empty the staging artifact bucket and delete the artifact stack. Verify exact names, tags and stack ownership before any deletion. Do not touch production stacks, tables, buckets, tokens, accounts or domains. These stage-only stateful resources explicitly allow deletion because they must contain disposable fixtures only.

AWS CLI/console operations must use authenticated operator credentials and explicit stage-scoped names; CI production role is deliberately not granted this authority. Keep staging code review separate from production application PR.
