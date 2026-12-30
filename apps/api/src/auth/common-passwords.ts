/**
 * Common passwords of 10 characters or more, refused at registration. Shorter ones are refused
 * by the length rule anyway. Compared in lower case, so "Password123" counts as "password123".
 */
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  '0123456789', '1234567890', '0987654321', '9876543210', '12345678910', '123456789a', 'a123456789',
  '1234567890a', '1q2w3e4r5t', '1q2w3e4r5t6y', 'q1w2e3r4t5', 'q1w2e3r4t5y6', '1qaz2wsx3edc', 'zaq12wsxcde3',
  'qwertyuiop', 'qwertyuiop1', 'qwerty1234', 'qwerty12345', 'qwerty123456', 'asdfghjkl1', 'asdfghjkl;',
  'zxcvbnm123', '1234qwerasdf', 'qwer1234asdf', 'abcd123456', 'abc1234567', 'abcdefghij', 'abcdefghijk',
  'abcdef123456', 'aaaaaaaaaa', '1111111111', '2222222222', '0000000000', '1212121212', '1122334455',
  '1234512345', '1234554321', '123123123123', '123321123321', '5555555555', '7777777777', '9999999999',
  'password10', 'password12', 'password123', 'password1234', 'password12345', 'password!!', 'password01',
  'passw0rd123', 'p@ssw0rd123', 'p@ssword123', 'passpass12', 'mypassword', 'mypassword1', 'mypassword123',
  'newpassword', 'newpassword1', 'changeme123', 'letmein123', 'welcome123', 'welcome1234', 'welcome2024',
  'welcome2025', 'welcome2026', 'iloveyou12', 'iloveyou123', 'iloveyou1234', 'sunshine123', 'princess123',
  'football123', 'baseball123', 'basketball', 'basketball1', 'superman123', 'batman1234', 'starwars123',
  'trustno1234', 'monkey12345', 'dragon12345', 'master12345', 'shadow12345', 'michael123', 'jennifer123',
  'computer123', 'internet123', 'administrator', 'admin12345', 'admin123456', 'administrator1', 'root123456',
  'default123', 'secret1234', 'secret12345', 'loveyou123', 'whatever123', 'jesus12345', 'jesuschrist',
  'godisgood1', 'blessed123', 'christ1234', 'samsung123', 'samsung1234', 'iphone1234', 'nokia12345',
  'google1234', 'facebook123', 'whatsapp123', 'instagram1', 'instagram123', 'football10', 'manchester',
  'manchester1', 'manunited1', 'liverpool1', 'liverpool123', 'arsenal123', 'chelsea123', 'barcelona1',
  'realmadrid', 'realmadrid1', 'simbasc123', 'yanga12345', 'yangaafrica', 'simba12345',
  'tanzania12', 'tanzania123', 'tanzania1234', 'tanzania2024', 'tanzania2025', 'tanzania2026',
  'daressalaam', 'daressalaam1', 'dar es salaam', 'dodoma1234', 'arusha1234', 'mwanza1234', 'zanzibar123',
  'kilimanjaro', 'kilimanjaro1', 'serengeti1', 'bongo12345', 'mpesa12345', 'mpesa123456', 'tigopesa123',
  'airtelmoney', 'vodacom123', 'vodacom1234', 'nakupenda1', 'nakupenda123', 'mungumwema', 'mungu12345',
  'nenosiri123', 'nenosiri1234', 'jumlisha123', 'jumlisha1234', 'jumlisha12345', 'jumlishapos',
  'duka123456', 'duka1234567', 'dukalangu1', 'biashara123', 'pesa123456', 'supermarket', 'supermarket1',
  'minimarket1', 'shop123456', 'cashier123', 'manager123', 'owner12345',
]);
