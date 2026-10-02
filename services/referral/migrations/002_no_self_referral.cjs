/**
 * A referrer cannot be the person they referred.
 *
 * Self-referral was rejected in the signup HTTP handler, and only there.
 * `insertRelations` -- the method that actually writes these rows, and the one the
 * mapping job calls in a batch -- would write `referrer_id = referred_id` without
 * complaint. A user with one code could enter it at their own signup and start
 * earning commission on their own betting.
 *
 * The row that results is also unrecoverable. `referred_id` is UNIQUE, so once a
 * user is recorded as referred, every later legitimate referral for them conflicts
 * and is skipped by the ON CONFLICT DO NOTHING. The player loses their referrer's
 * commission permanently, and nothing reports an error.
 *
 * A CHECK constraint is the right place for this rather than more application
 * code: it holds for every writer, including a future batch import or a script, and
 * it cannot be bypassed by calling the repository directly.
 *
 * Note this does not remove the handler check, and should not: the handler also
 * rejects same-*device* referral via a second auth call, which no constraint can
 * express. This closes the path that had no check at all.
 */
exports.up = (pgm) => {
  pgm.addConstraint(
    "referral_relations",
    "referral_relations_self_referral_check",
    "CHECK (referrer_id <> referred_id)",
  );
};

exports.down = (pgm) => {
  pgm.dropConstraint("referral_relations", "referral_relations_self_referral_check");
};
