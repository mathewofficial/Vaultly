/* Vaultly — backend configuration.
 *
 * Both values are PUBLIC by design: the publishable key only identifies the project.
 * Real protection comes from Row Level Security in supabase/schema.sql plus end-to-end
 * encryption, so the server only ever holds ciphertext.
 * Never put a secret / service_role key in this file. */
(function (g) {
  'use strict';
  const VL = (g.VL = g.VL || {});
  VL.config = VL.config || {};
  VL.config.supabase = {
    url: 'https://vqzorhtkpqlmlppmfbpv.supabase.co',
    key: 'sb_publishable_Pf0GtodhQGWopsqa3cI3_A_yiWjsPgk',
  };
})(globalThis);
