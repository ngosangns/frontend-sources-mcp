import { fold } from './text.js';

/** Vietnamese UI terms -> what English sources call them. Used only to widen a search. */
const TERMS: Record<string, string[]> = {
  'bảng dữ liệu': ['data table', 'data grid', 'table'], 'bảng điều khiển': ['dashboard'], 'bảng giá': ['pricing'], 'bảng màu': ['palette', 'color'], 'bảng': ['table'],
  'biểu mẫu': ['form'], 'nút bấm': ['button'], 'nút': ['button'], 'ô nhập': ['input'], 'nhập liệu': ['input', 'form'], 'ô chọn': ['checkbox', 'select'],
  'hộp kiểm': ['checkbox'], 'nút chọn': ['radio'], 'công tắc': ['switch', 'toggle'], 'thanh trượt': ['slider'], 'hộp chọn': ['select', 'combobox'], 'danh sách chọn': ['select', 'dropdown'],
  'chọn ngày': ['date picker', 'calendar'], 'chọn giờ': ['time picker'], 'chọn màu': ['color picker'], 'lịch': ['calendar'], 'ngày giờ': ['date', 'time'],
  'tải lên': ['upload'], 'tải xuống': ['download'], 'kéo thả': ['drag', 'sortable'], 'tìm kiếm': ['search'], 'lọc': ['filter'], 'sắp xếp': ['sort'],
  'thanh bên': ['sidebar'], 'thanh điều hướng': ['navbar', 'navigation'], 'điều hướng': ['navigation', 'nav'], 'thanh công cụ': ['toolbar'], 'trình đơn': ['menu'], 'thực đơn': ['menu'], 'danh mục': ['menu', 'category'],
  'đầu trang': ['header'], 'chân trang': ['footer'], 'trang chủ': ['home', 'landing'], 'trang đích': ['landing'], 'phân trang': ['pagination'], 'đường dẫn': ['breadcrumb'],
  'hộp thoại': ['dialog', 'modal'], 'cửa sổ bật lên': ['popup', 'modal', 'popover'], 'ngăn kéo': ['drawer', 'sheet'], 'chú giải': ['tooltip'], 'gợi ý': ['tooltip', 'suggestion'],
  'thông báo': ['toast', 'notification', 'alert'], 'cảnh báo': ['alert'], 'huy hiệu': ['badge'], 'nhãn': ['label', 'badge', 'tag'], 'thẻ': ['card'], 'ảnh đại diện': ['avatar'],
  'thư viện ảnh': ['gallery'], 'hình ảnh': ['image'], 'ảnh': ['image', 'photo'], 'băng chuyền': ['carousel'], 'trình chiếu': ['carousel', 'slider'], 'video': ['video'], 'âm thanh': ['audio', 'sound'],
  'tiến trình': ['progress'], 'tiến độ': ['progress'], 'đang tải': ['loader', 'loading', 'spinner'], 'khung xương': ['skeleton'], 'xếp chồng': ['accordion', 'stack'], 'thu gọn': ['collapsible', 'accordion'],
  'dòng thời gian': ['timeline'], 'các bước': ['stepper', 'steps'], 'đánh giá': ['rating', 'testimonial'], 'nhận xét': ['comment', 'testimonial'], 'bình luận': ['comment'],
  'trò chuyện': ['chat'], 'tin nhắn': ['chat', 'message'], 'đăng nhập': ['login', 'sign in'], 'đăng ký': ['signup', 'sign up', 'register'], 'mật khẩu': ['password'], 'tài khoản': ['account'], 'cài đặt': ['settings', 'install'], 'hồ sơ': ['profile'],
  'thanh toán': ['payment', 'checkout'], 'giỏ hàng': ['cart'], 'sản phẩm': ['product'], 'bán hàng': ['ecommerce', 'sales'], 'quản trị': ['admin', 'dashboard'], 'thống kê': ['stats', 'statistics', 'analytics'],
  'biểu đồ': ['chart', 'graph'], 'biểu đồ cột': ['bar chart'], 'biểu đồ tròn': ['pie chart', 'donut'], 'biểu đồ đường': ['line chart'], 'sơ đồ': ['diagram', 'flow'], 'bản đồ': ['map'],
  'bố cục': ['layout'], 'lưới': ['grid'], 'chia khung': ['resizable', 'split'], 'khung': ['frame', 'panel'], 'cuộn': ['scroll'], 'phông chữ': ['font'], 'phông': ['font'], 'kiểu chữ': ['typography', 'font'], 'chữ': ['text', 'font'],
  'biểu tượng': ['icon'], 'màu sắc': ['color'], 'giao diện': ['theme', 'ui'], 'chủ đề': ['theme'], 'chế độ tối': ['dark mode'], 'hiệu ứng': ['effect', 'animation'], 'chuyển động': ['animation', 'motion'], 'nền': ['background'],
  'thẻ giá': ['pricing card'], 'chữ ký': ['signature'], 'ký tên': ['signature', 'sign'], 'biểu đồ nhỏ': ['sparkline'], 'biểu đồ mini': ['sparkline'], 'biểu đồ đường nhỏ': ['sparkline'], 'vẽ': ['draw'], 'vẽ tay': ['hand drawn'],
  'chuột': ['mouse'], 'chuột phải': ['right click', 'context menu'], 'con trỏ': ['cursor'], 'bàn phím': ['keyboard'], 'phím tắt': ['shortcut'], 'người dùng': ['user'], 'tệp': ['file'], 'tập tin': ['file'], 'sao chép': ['copy'], 'xem trước': ['preview'],
  'số điện thoại': ['phone number'], 'mã qr': ['qr code'], 'mã xác nhận': ['otp', 'verification code'], 'đếm ngược': ['countdown'], 'quả địa cầu': ['globe'], 'cờ': ['flag'],
  'soạn thảo': ['editor'], 'mã nguồn': ['code'], 'cây thư mục': ['tree', 'file tree'], 'đa ngôn ngữ': ['i18n'], 'thiết kế': ['design'], 'mẫu': ['template'], 'khối': ['block'], 'thành phần': ['component'], 'công cụ': ['tool'], 'thư viện': ['library'], 'dữ liệu': ['data'],
};

// Without their accents these read as ordinary English words.
const ACCENTED_ONLY = new Set(['thẻ']);

const entries = Object.entries(TERMS)
  .map(([vi, english]) => ({ vi, key: fold(vi).split(' '), english }))
  .sort((a, b) => b.key.length - a.key.length);

/** One thing the query asks for: any of these word lists satisfies it, the first being what was typed. */
export type Group = string[][];

/** Other words of Vietnamese UI requests. Not translated: they only help to read text typed without accents. */
const PLAIN = ('người dùng,cho,bằng,trong,ngoài,trên,dưới,giữa,cạnh,bên,của,và,với,để,một,các,có,khi,theo,như,từ,không,nhiều,mỗi,đang,được,tự động,hiển thị,hiện,ẩn,chọn,nhập,xem,xóa,thêm,sửa,lưu,gửi,tải,mở,đóng,' +
  'nhỏ,lớn,ngang,dọc,tròn,vuông,tối,sáng,màu,số,tiền,giá,ngày,giờ,tháng,năm,tên,mã,ảnh,chữ,tay,trang,web,dạng,kiểu,mục,bộ,phần,gói,ba,hai,đợt,giảm giá,đồng hồ,đường,cột,dòng,hàng,văn bản,trình,nút,đăng xuất,' +
  'xác nhận,điện thoại,địa chỉ,họ,liên hệ,hỗ trợ,tiếng việt,thế giới,tương tác,quay,đẹp,đơn giản,trợ lý,cá nhân,nhóm,lịch sử,đơn hàng,khách hàng,nhân viên,báo cáo,doanh thu').split(',');

const syllables = [...Object.keys(TERMS), ...PLAIN]
  .map((vi) => ({ vi: vi.split(' '), key: fold(vi).split(' ') }))
  .sort((a, b) => b.key.length - a.key.length);

/**
 * The accents of Vietnamese typed without them, from the terms above: "bieu do nho" -> "biểu đồ nhỏ". Text that has
 * accents, or in which no term of two or more words is found (likely English), is returned as it is.
 */
export function restore(text: string): string {
  const typed = text.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean);
  if (typed.some((t) => t !== fold(t))) return text;
  const out: string[] = [];
  let known = 0, phrases = 0;
  for (let i = 0; i < typed.length; ) {
    const hit = syllables.find((e) => e.key.every((k, n) => typed[i + n] === k));
    out.push(...(hit?.vi ?? [typed[i]!]));
    if (hit) known += hit.key.length;
    if (hit && hit.key.length > 1) phrases++;
    i += hit?.key.length ?? 1;
  }
  return phrases && known * 2 > typed.length ? out.join(' ') : text;
}

export function expand(text: string): Group[] {
  const typed = text.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean);
  const words = typed.map(fold);
  const groups: Group[] = [];
  for (let i = 0; i < words.length; ) {
    const hit = entries.find((e) => e.key.every((k, n) => words[i + n] === k) && (!ACCENTED_ONLY.has(e.vi) || typed[i] === e.vi));
    const length = hit?.key.length ?? 1;
    const own = words.slice(i, i + length);
    groups.push(hit ? [own, ...hit.english.filter((e) => e !== own.join(' ')).map((e) => e.split(' '))] : [own]);
    i += length;
  }
  return groups;
}

/**
 * What is embedded for a query. Vietnamese is read worse than English by the model, so the English of the terms
 * found goes with it.
 */
export function toEmbed(text: string): string {
  const full = restore(text);
  if (fold(full) === full.toLowerCase()) return full;
  const english = new Set(expand(full).flatMap((group) => group.slice(1).map((alt) => alt.join(' '))));
  return english.size ? `${full} (${[...english].join(', ')})` : full;
}
