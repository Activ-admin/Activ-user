class IndianState {
  final String code;
  final String name;
  const IndianState(this.code, this.name);
}

const indianStates = <IndianState>[
  IndianState('01', 'Jammu and Kashmir'),
  IndianState('02', 'Himachal Pradesh'),
  IndianState('03', 'Punjab'),
  IndianState('04', 'Chandigarh'),
  IndianState('05', 'Uttarakhand'),
  IndianState('06', 'Haryana'),
  IndianState('07', 'Delhi'),
  IndianState('08', 'Rajasthan'),
  IndianState('09', 'Uttar Pradesh'),
  IndianState('10', 'Bihar'),
  IndianState('11', 'Sikkim'),
  IndianState('12', 'Arunachal Pradesh'),
  IndianState('13', 'Nagaland'),
  IndianState('14', 'Manipur'),
  IndianState('15', 'Mizoram'),
  IndianState('16', 'Tripura'),
  IndianState('17', 'Meghalaya'),
  IndianState('18', 'Assam'),
  IndianState('19', 'West Bengal'),
  IndianState('20', 'Jharkhand'),
  IndianState('21', 'Odisha'),
  IndianState('22', 'Chhattisgarh'),
  IndianState('23', 'Madhya Pradesh'),
  IndianState('24', 'Gujarat'),
  IndianState('26', 'Dadra and Nagar Haveli and Daman and Diu'),
  IndianState('27', 'Maharashtra'),
  IndianState('29', 'Karnataka'),
  IndianState('30', 'Goa'),
  IndianState('31', 'Lakshadweep'),
  IndianState('32', 'Kerala'),
  IndianState('33', 'Tamil Nadu'),
  IndianState('34', 'Puducherry'),
  IndianState('35', 'Andaman and Nicobar Islands'),
  IndianState('36', 'Telangana'),
  IndianState('37', 'Andhra Pradesh'),
  IndianState('38', 'Ladakh'),
];

IndianState? indianStateByCode(String? code) {
  for (final state in indianStates) {
    if (state.code == code) return state;
  }
  return null;
}

String? indianStateCodeForName(String? value) {
  if (value == null || value.trim().isEmpty) return null;
  final normalized = value
      .trim()
      .toUpperCase()
      .replaceAll(RegExp(r'\s+'), ' ')
      .replaceAll('&', 'AND');
  const aliases = <String, String>{
    'ANDHRA PRADESH': '37',
    'ARUNACHAL PRADESH': '12',
    'ASSAM': '18',
    'BIHAR': '10',
    'CHHATTISGARH': '22',
    'GOA': '30',
    'GUJARAT': '24',
    'HARYANA': '06',
    'HIMACHAL PRADESH': '02',
    'JAMMU AND KASHMIR': '01',
    'JHARKHAND': '20',
    'KARNATAKA': '29',
    'KERALA': '32',
    'LADAKH': '38',
    'MADHYA PRADESH': '23',
    'MAHARASHTRA': '27',
    'MANIPUR': '14',
    'MEGHALAYA': '17',
    'MIZORAM': '15',
    'NAGALAND': '13',
    'ODISHA': '21',
    'ORISSA': '21',
    'PUNJAB': '03',
    'RAJASTHAN': '08',
    'SIKKIM': '11',
    'TAMIL NADU': '33',
    'TELANGANA': '36',
    'TRIPURA': '16',
    'UTTARAKHAND': '05',
    'UTTAR PRADESH': '09',
    'WEST BENGAL': '19',
    'ANDAMAN AND NICOBAR ISLANDS': '35',
    'CHANDIGARH': '04',
    'DADRA AND NAGAR HAVELI AND DAMAN AND DIU': '26',
    'DELHI': '07',
    'LAKSHADWEEP': '31',
    'PUDUCHERRY': '34',
  };
  final code = aliases[normalized] ?? normalized;
  return indianStateByCode(code) == null ? null : code;
}
