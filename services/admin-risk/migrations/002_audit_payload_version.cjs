exports.up = (pgm) => {
  // Existing rows were hashed over the legacy three-field payload. New rows
  // commit the target and operator attribution too. The version is stored so a
  // verifier can reproduce either hash without guessing the payload shape.
  pgm.addColumn(
    { schema: "admin", name: "audit_logs" },
    {
      payload_version: {
        type: "integer",
        notNull: true,
        default: 1,
        comment: "1 = legacy {targetResource,before,after}; 2 = includes targetId, ipAddress and userAgent",
      },
    },
  );
};

exports.down = (pgm) => {
  pgm.dropColumn({ schema: "admin", name: "audit_logs" }, "payload_version");
};

exports.shorthands = undefined;
