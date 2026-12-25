import type { Driver, Order, Product, Shop, ShopStock, Village } from './types';

// Obviously fake demo data: 12 products, 6 shops, 5 villages, 3 drivers, 10 farmers.
// Same set is seeded by the backend (backend/app/seed.py).
export const demoVillages: Village[] = [
  { id: 'v1', name: 'Demo Rampur', nameTe: 'డెమో రాంపూర్', mandal: 'Demo Mandal', lat: 17.10, lng: 78.40 },
  { id: 'v2', name: 'Demo Kothapalli', nameTe: 'డెమో కొత్తపల్లి', mandal: 'Demo Mandal', lat: 17.14, lng: 78.44 },
  { id: 'v3', name: 'Demo Lingapur', nameTe: 'డెమో లింగాపూర్', mandal: 'Demo Mandal', lat: 17.06, lng: 78.36 },
  { id: 'v4', name: 'Demo Chintal', nameTe: 'డెమో చింతల్', mandal: 'Demo Mandal', lat: 17.18, lng: 78.38 },
  { id: 'v5', name: 'Demo Vemulawada Road', nameTe: 'డెమో వేములవాడ రోడ్', mandal: 'Demo Mandal', lat: 17.12, lng: 78.50 },
];
const P = (id: string, name: string, nameTe: string, category: string, weightKg: number, mrp: number, subsidised = false, availabilityOnly = false): Product => ({
  id, name, nameTe, category, unit: 'bag', weightKg, mrpPaise: mrp * 100, subsidised, availabilityOnly,
  description: `${name} — demo product. Follow label instructions and soil test advice.`,
  descriptionTe: `${nameTe} — డెమో ఉత్పత్తి. లేబుల్ సూచనలు, నేల పరీక్ష సలహా పాటించండి.`,
});
export const demoProducts: Product[] = [
  { ...P('p1', 'Gromor Bharat Urea 45kg', 'Gromor Bharat యూరియా 45 కిలోలు', 'fertiliser', 45, 266, true, true), brand: 'Gromor', manufacturer: 'Coromandel International', grade: '46:0:0' },
  { ...P('p2', 'Gromor Bharat DAP 50kg', 'Gromor Bharat DAP 50 కిలోలు', 'fertiliser', 50, 1350, true), brand: 'Gromor', manufacturer: 'Coromandel International', grade: '18:46:0' },
  P('p3', 'NPK 20:20:0 50kg', 'NPK 20:20:0 50 కిలోలు', 'fertiliser', 50, 1450, true),
  P('p4', 'MOP Potash 50kg', 'MOP పొటాష్ 50 కిలోలు', 'fertiliser', 50, 1700, true),
  P('p5', 'SSP 50kg', 'SSP 50 కిలోలు', 'fertiliser', 50, 560, true),
  P('p6', 'Zinc Sulphate 10kg', 'జింక్ సల్ఫేట్ 10 కిలోలు', 'fertiliser', 10, 480),
  P('p7', 'Neem Cake 25kg', 'వేప పిండి 25 కిలోలు', 'organic', 25, 900),
  P('p8', 'Vermicompost 25kg', 'వానపాము ఎరువు 25 కిలోలు', 'organic', 25, 650),
  P('p9', 'Paddy Seed MTU-1010 10kg', 'వరి విత్తనం MTU-1010 10 కిలోలు', 'seed', 10, 750),
  P('p10', 'Cotton Seed Bt 450g', 'పత్తి విత్తనం Bt 450 గ్రా', 'seed', 1, 930),
  P('p11', 'Chlorpyrifos 1L (demo)', 'క్లోర్‌పైరిఫాస్ 1 లీ (డెమో)', 'pesticide', 1, 620),
  P('p12', 'Hand Sprayer 16L', 'చేతి స్ప్రేయర్ 16 లీ', 'tools', 4, 1800),
];
const S = (id: string, name: string, villageId: string, dist: number, expiry = '2027-03-31'): Shop => {
  const v = demoVillages.find((x) => x.id === villageId)!;
  return {
    id, name, villageId, villageName: v.name, authorisationNo: `DEMO-TS-${id.toUpperCase()}-0000`,
    authorisationExpiry: expiry, upiId: `${id}.demo@okdemo`, phone: '9000000000',
    openingHours: '8:00 AM – 8:00 PM', isOpen: true, approved: true,
    lat: v.lat + 0.01, lng: v.lng + 0.01, distanceKm: dist, rating: 0, // no made-up ratings, even in demo (#105)
  };
};
export const demoShops: Shop[] = [
  S('s1', 'Demo Sri Sai Fertilisers', 'v1', 1.2),
  S('s2', 'Demo Kisan Agro Centre', 'v2', 3.4),
  S('s3', 'Demo Rythu Seva Kendra', 'v3', 4.1),
  S('s4', 'Demo Green Valley Agro', 'v4', 5.6),
  S('s5', 'Demo Annapurna Traders', 'v5', 6.8),
  S('s6', 'Demo Expired Licence Shop', 'v1', 0.8, '2024-01-01'), // hidden: expired authorisation
];
export const demoStock: ShopStock[] = demoShops.flatMap((shop, si) =>
  demoProducts.map((p, pi) => ({
    shopId: shop.id, productId: p.id,
    qty: (si * 7 + pi * 3) % 5 === 0 ? 0 : 8 + ((si * 11 + pi * 5) % 40),
    pricePaise: Math.max(100, (p.mrpPaise ?? 10000) - ((si + pi) % 4) * 1000),
    outOfStock: (si * 7 + pi * 3) % 5 === 0,
    updatedAt: 'today 8:30 AM',
  })));
export const demoDrivers: Driver[] = [
  { id: 'd1', name: 'Demo Driver Raju', phone: '9000000011', vehicleType: 'Tractor trolley', capacityKg: 1000, isOnline: true, approved: true, villageId: 'v1' },
  { id: 'd2', name: 'Demo Driver Imran', phone: '9000000012', vehicleType: 'Mini truck', capacityKg: 750, isOnline: true, approved: true, villageId: 'v2' },
  { id: 'd3', name: 'Demo Driver Srinu', phone: '9000000013', vehicleType: 'Auto rickshaw', capacityKg: 300, isOnline: false, approved: true, villageId: 'v3' },
];
export const demoFarmers = Array.from({ length: 10 }, (_, i) => ({
  id: `f${i + 1}`, name: `Demo Farmer ${i + 1}`, phone: `90000000${20 + i}`,
  villageId: demoVillages[i % 5]!.id,
}));
export const demoOrders: Order[] = [
  {
    id: 'o1', farmerName: 'Demo Farmer 1', farmerPhone: '9000000020', shopId: 's1',
    shopName: 'Demo Sri Sai Fertilisers', shopPhone: '9000000000', villageId: 'v1', villageName: 'Demo Rampur',
    fulfilment: 'delivery', state: 'awaiting_driver',
    items: [{ productId: 'p7', productName: 'Neem Cake 25kg', qty: 2, pricePaise: 88000, weightKg: 25 }],
    itemTotalPaise: 176000, deliveryFeePaise: 15000, pickupCode: '4821', deliveryOtp: '7350',
    address: 'Demo house near bus stop', createdAt: 'today 9:10 AM',
  },
  {
    id: 'o2', farmerName: 'Demo Farmer 1', farmerPhone: '9000000020', shopId: 's2',
    shopName: 'Demo Kisan Agro Centre', shopPhone: '9000000000', villageId: 'v1', villageName: 'Demo Rampur',
    fulfilment: 'pickup', state: 'ready', paymentDeclared: true, paymentConfirmed: true,
    items: [{ productId: 'p2', productName: 'DAP 50kg', qty: 1, pricePaise: 134000, weightKg: 50 }],
    itemTotalPaise: 134000, deliveryFeePaise: 0, pickupCode: '9917', deliveryOtp: '0000',
    paymentMethod: 'upi', createdAt: 'yesterday 4:20 PM',
  },
  {
    id: 'o3', farmerName: 'Demo Farmer 2', farmerPhone: '9000000021', shopId: 's1',
    shopName: 'Demo Sri Sai Fertilisers', shopPhone: '9000000000', villageId: 'v2', villageName: 'Demo Kothapalli',
    fulfilment: 'delivery', state: 'requested',
    // stockQty 2 < qty 4: demo-only shortfall example for #773.
    items: [{ productId: 'p8', productName: 'Vermicompost 25kg', qty: 4, pricePaise: 64000, weightKg: 25, stockQty: 2, stockOutOfStock: false }],
    itemTotalPaise: 256000, deliveryFeePaise: 20000, pickupCode: '1234', deliveryOtp: '5678',
    address: 'Demo farm road', createdAt: 'today 9:40 AM',
  },
];
export const demoLogins = {
  farmer: { phone: '9000000020', otp: '123456' },
  shop: { phone: '9000000000', otp: '123456' },
  driver: { phone: '9000000011', otp: '123456' },
  admin: { phone: '9000000099', otp: '123456' },
};
