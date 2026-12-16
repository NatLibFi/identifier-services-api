-- monograph audit entry v2.0.0
CREATE TABLE monograph_audit_entry (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  operation VARCHAR(64) NOT NULL,
  primary_table VARCHAR(64),
  primary_table_primary_key INT UNSIGNED,
  comment VARCHAR(300),
  `user` VARCHAR(64) NOT NULL,
  created DATETIME NOT NULL,
  PRIMARY KEY (id),
  INDEX idx_operation_created (operation, created),
  INDEX idx_entity (primary_table, primary_table_primary_key)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE utf8mb4_swedish_ci;