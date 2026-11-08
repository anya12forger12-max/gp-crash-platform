# Compliance Checklist (Template)

## Registration
- [ ] Choose legal structure (Sole proprietorship / LLC / LLP / Private Limited)
- [ ] Register company with local authorities
- [ ] Obtain tax identification number
- [ ] Open business bank account

## Governance
- [ ] Appoint directors with relevant experience
- [ ] Draft Articles of Association
- [ ] Draft Memorandum of Association
- [ ] Establish board responsibilities and liability protections

## Gaming Compliance
- [ ] Obtain required gaming licenses
- [ ] Implement responsible-gaming tools
- [ ] Ensure age verification and KYC
- [ ] Comply with data protection (GDPR/CCPA/etc.)

## Ongoing
- [ ] Annual filings
- [ ] Tax compliance
- [ ] Regular legal review

## Gaming Legislation (India / International)
- [ ] Review state/regional gaming laws (in-state vs out-of-state)
- [ ] Review federal laws (IGRA, UIGEA, local equivalents)
- [ ] Confirm licensing requirements for online gambling
- [ ] Implement AML/KYC controls
- [ ] Implement cybersecurity and data privacy measures (GDPR/CCPA/local)
- [ ] Engage qualified legal counsel for jurisdiction-specific advice

## Payment Gateway Licensing (Item 9 — Financial Regulation)
- [ ] Determine jurisdictions where real-money payments will be processed
- [ ] Identify required payment gateway licences for each jurisdiction (PPI, PSP, EMI, MSB, etc.)
- [ ] Obtain payment gateway licences before processing real-money transactions
- [ ] Execute contracts with licensed payment gateway providers
- [ ] Configure `CRYPTO_WEBHOOK_SECRET` and `FIAT_WEBHOOK_SECRET` with provider-issued values
- [ ] Set `WITHDRAW_REVIEW_THRESHOLD` appropriate to risk appetite
- [ ] Achieve PCI-DSS compliance (if processing card payments)
- [ ] Integrate KYC/AML provider for customer identification on payment accounts
- [ ] Establish payment reconciliation process (daily reconciliation with provider settlement reports)
- [ ] Establish withdrawal review operational procedure (daily review of `awaiting_approval` withdrawals)
- [ ] Engage qualified legal counsel for jurisdiction-specific payment licensing advice

## Ongoing
- [ ] Annual filings
- [ ] Tax compliance
- [ ] Regular legal review
- [ ] Quarterly PCI-DSS ASV scan (if processing cards)
- [ ] Payment gateway licence renewal tracking
