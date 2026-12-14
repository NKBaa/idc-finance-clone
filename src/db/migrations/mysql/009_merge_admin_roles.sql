UPDATE users SET role = 'admin' WHERE role = 'super_admin';
UPDATE ticket_messages SET author_role = 'admin' WHERE author_role = 'super_admin';
