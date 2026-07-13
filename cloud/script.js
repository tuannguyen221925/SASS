// ============================================================
// SaaS Storage VIP - Supabase + Giao diện Dashboard + Thùng rác
// ============================================================

const SUPABASE_URL = "https://qulbawnlmoxdoigsoghz.supabase.co";
const SUPABASE_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InF1bGJhd25sbW94ZG9pZ3NvZ2h6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAzNzM3MDcsImV4cCI6MjA5NTk0OTcwN30.m1OkKrKYeZdZ_vjHghYjJhiP-9CDnMzv9LEVJVTT9nI";
const BUCKET_NAME = "user-files";
const TOTAL_QUOTA = 100 * 1024 * 1024;

const supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

let currentUser = null;
let cachedItems = [];
let cachedTrashItems = [];
let selectedCategoryTag = "all";
let authMode = "login";
let editingItemId = null;
let aiChatHistory = [];
let deletedColumnWarningShown = false;
let notificationItems = [];
let notificationsOpen = false;

const CATEGORY_CONFIG = {
    "học tập": { label: "Học tập", icon: "graduation-cap", css: "study" },
    "công việc": { label: "Công việc", icon: "briefcase-business", css: "work" },
    "sáng tạo": { label: "Sáng tạo", icon: "lightbulb", css: "create" },
    "khác": { label: "Khác", icon: "folder", css: "other" }
};

window.addEventListener("load", initApp);

async function initApp() {
    initTheme();
    setupEventListeners();
    updateCurrentDate();
    refreshIcons();

    try {
        const { data, error } = await supabaseClient.auth.getSession();
        if (error) throw error;

        const authUser = data?.session?.user;
        if (!authUser) {
            clearLocalSession();
            showAuth();
            return;
        }

        // Phiên tồn tại nhưng chưa hoàn tất bước 2FA (VD: đóng trình duyệt giữa chừng) -> yêu cầu nhập lại mã.
        const needsMfa = await checkAndPromptMfa();
        if (needsMfa) { showAuth(); return; }

        const savedProfile = safeParseJson(localStorage.getItem("currentUser"));
        currentUser = await resolveAppUserProfile(authUser, savedProfile?.username);
        localStorage.setItem("currentUser", JSON.stringify(currentUser));
        await enterDashboard();
    } catch (error) {
        console.error("Không thể khôi phục phiên đăng nhập:", error);
        clearLocalSession();
        showAuth();
        showToast("Phiên đăng nhập không còn hợp lệ. Vui lòng đăng nhập lại.", "warning");
    }
}

function setupEventListeners() {
    const noteInput = document.getElementById("txtNoiDung");
    const searchInput = document.getElementById("searchInput");
    const toolbarCategory = document.getElementById("toolbarCategory");
    const sortSelect = document.getElementById("sortSelect");
    const trashSearch = document.getElementById("trashSearchInput");
    const trashSort = document.getElementById("trashSortSelect");
    const fileInput = document.getElementById("fileInput");
    const dropZone = document.getElementById("fileDropZone");

    noteInput?.addEventListener("input", () => {
        document.getElementById("charCount").textContent = `${noteInput.value.length} ký tự`;
    });

    searchInput?.addEventListener("input", filterDuLieu);
    toolbarCategory?.addEventListener("change", () => {
        selectedCategoryTag = toolbarCategory.value || "all";
        filterDuLieu();
    });
    sortSelect?.addEventListener("change", filterDuLieu);
    trashSearch?.addEventListener("input", filterTrashItems);
    trashSort?.addEventListener("change", filterTrashItems);

    const handleAuthEnter = event => {
        if (event.key === "Enter") handleAuthSubmit();
    };
    document.getElementById("email")?.addEventListener("keydown", handleAuthEnter);
    document.getElementById("password")?.addEventListener("keydown", handleAuthEnter);
    document.getElementById("mfaLoginCode")?.addEventListener("keydown", event => {
        if (event.key === "Enter") confirmMfaLogin();
    });
    document.getElementById("mfaEnrollCode")?.addEventListener("keydown", event => {
        if (event.key === "Enter") confirmMfaEnroll();
    });

    if (dropZone && fileInput) {
        ["dragenter", "dragover"].forEach(name => {
            dropZone.addEventListener(name, event => {
                event.preventDefault();
                dropZone.classList.add("dragover");
            });
        });
        ["dragleave", "drop"].forEach(name => {
            dropZone.addEventListener(name, event => {
                event.preventDefault();
                dropZone.classList.remove("dragover");
            });
        });
        dropZone.addEventListener("drop", event => {
            const files = event.dataTransfer?.files;
            if (!files?.length) return;
            const transfer = new DataTransfer();
            transfer.items.add(files[0]);
            fileInput.files = transfer.files;
            handleFileSelect();
        });
    }

    document.addEventListener("keydown", event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
            event.preventDefault();
            focusSearch();
        }

        if (event.key === "Escape") {
            closeNotifications();
        }
    });

    document.addEventListener("click", event => {
        const wrap = document.querySelector(".notification-wrap");
        if (notificationsOpen && wrap && !wrap.contains(event.target)) {
            closeNotifications();
        }
    });
}

// ==================== SESSION / PROFILE ====================
function safeParseJson(value) {
    try { return value ? JSON.parse(value) : null; }
    catch (_) { return null; }
}

function clearLocalSession() {
    currentUser = null;
    cachedItems = [];
    cachedTrashItems = [];
    localStorage.removeItem("currentUser");
}

async function chooseProfileWithMostData(profiles) {
    if (!Array.isArray(profiles) || profiles.length <= 1) return profiles?.[0] || null;

    const ids = profiles.map(profile => profile.id).filter(id => id !== undefined && id !== null);
    if (!ids.length) return profiles[0];

    const { data, error } = await supabaseClient
        .from("kho_luu_tru")
        .select("user_id")
        .in("user_id", ids);

    if (error) {
        console.warn("Không thể đếm dữ liệu theo hồ sơ:", error.message);
        return profiles[0];
    }

    const counts = new Map(ids.map(id => [String(id), 0]));
    (data || []).forEach(row => {
        const key = String(row.user_id);
        counts.set(key, (counts.get(key) || 0) + 1);
    });

    return [...profiles].sort((a, b) => {
        const diff = (counts.get(String(b.id)) || 0) - (counts.get(String(a.id)) || 0);
        if (diff !== 0) return diff;
        return Number(a.id || 0) - Number(b.id || 0);
    })[0];
}

async function resolveAppUserProfile(authUser, preferredUsername = "") {
    if (!authUser?.id) throw new Error("Không tìm thấy tài khoản Supabase Auth.");

    const username = preferredUsername || authUser.email?.split("@")[0] || `user_${authUser.id.slice(0, 8)}`;

    // Luôn ưu tiên hồ sơ gắn đúng auth_id để không lấy nhầm user_id khi tải lại trang.
    const { data: exactProfiles, error: exactError } = await supabaseClient
        .from("app_users")
        .select("*")
        .eq("auth_id", authUser.id);
    if (exactError) throw exactError;

    let profile = await chooseProfileWithMostData(exactProfiles || []);
    if (profile) return profile;

    // Tương thích dữ liệu cũ chưa được liên kết auth_id.
    const { data: usernameProfiles, error: usernameError } = await supabaseClient
        .from("app_users")
        .select("*")
        .eq("username", username);
    if (usernameError) throw usernameError;

    const linkableProfiles = (usernameProfiles || []).filter(row => !row.auth_id || row.auth_id === authUser.id);
    profile = await chooseProfileWithMostData(linkableProfiles);

    if (profile) {
        if (!profile.auth_id) {
            const { data: updated, error: updateError } = await supabaseClient
                .from("app_users")
                .update({ auth_id: authUser.id })
                .eq("id", profile.id)
                .select("*")
                .maybeSingle();
            if (updateError) throw updateError;
            if (updated) profile = updated;
        }
        return profile;
    }

    let insertUsername = username;
    let created = null;
    let insertError = null;

    for (let attempt = 0; attempt < 5; attempt++) {
        const { data, error } = await supabaseClient
            .from("app_users")
            .insert({ username: insertUsername, role: "user", auth_id: authUser.id })
            .select("*")
            .single();

        if (!error) { created = data; insertError = null; break; }

        // Username đã bị chiếm bởi 1 auth_id khác (VD: tài khoản Auth cũ bị xoá/tạo lại) -> thêm hậu tố và thử lại.
        insertError = error;
        if (error.code === "23505") {
            insertUsername = `${username}_${authUser.id.slice(0, 4)}${attempt > 0 ? attempt : ""}`;
            continue;
        }
        break;
    }

    if (insertError) throw insertError;
    return created;
}

async function requireActiveSession() {
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw new Error(`Không thể kiểm tra phiên đăng nhập: ${error.message}`);

    const authUser = data?.session?.user;
    if (!authUser) {
        clearLocalSession();
        showAuth();
        throw new Error("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
    }

    if (!currentUser || String(currentUser.auth_id || "") !== String(authUser.id)) {
        currentUser = await resolveAppUserProfile(authUser, currentUser?.username);
        localStorage.setItem("currentUser", JSON.stringify(currentUser));
        updateUserUI();
    }

    return authUser;
}

// ==================== AUTH ====================
function switchAuthMode(mode) {
    authMode = mode;
    document.getElementById("tabLogin")?.classList.toggle("active", mode === "login");
    document.getElementById("tabRegister")?.classList.toggle("active", mode === "register");
    document.getElementById("btnAuthAction").textContent = mode === "login" ? "Đăng nhập" : "Đăng ký";
}

async function handleAuthSubmit() {
    if (authMode === "login") await dangNhap();
    else await dangKy();
}

async function dangKy() {
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value.trim();
    if (!email || !password) return showToast("Vui lòng nhập email và mật khẩu.", "warning");

    const button = document.getElementById("btnAuthAction");
    setButtonLoading(button, true, "Đang đăng ký...");
    try {
        const { data, error } = await supabaseClient.auth.signUp({ email, password });
        if (error) throw error;
        // Hồ sơ app_users sẽ được tạo/liên kết sau khi người dùng đăng nhập thành công.

        showToast("Đăng ký thành công. Hãy kiểm tra email để kích hoạt tài khoản.", "success");
        switchAuthMode("login");
    } catch (error) {
        showToast(`Lỗi đăng ký: ${error.message}`, "error");
    } finally {
        setButtonLoading(button, false);
    }
}

async function dangNhap() {
    const email = document.getElementById("email").value.trim();
    const password = document.getElementById("password").value.trim();
    if (!email || !password) return showToast("Vui lòng nhập email và mật khẩu.", "warning");

    const button = document.getElementById("btnAuthAction");
    setButtonLoading(button, true, "Đang đăng nhập...");
    try {
        const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
        if (error) throw error;

        // Mật khẩu đúng, nhưng nếu tài khoản đã bật 2FA thì phải nhập mã Google Authenticator trước khi vào dashboard.
        const needsMfa = await checkAndPromptMfa();
        if (needsMfa) return; // Modal nhập mã đã mở, phần còn lại xử lý ở confirmMfaLogin()

        await setupSession(data.user);
    } catch (error) {
        showToast(`Lỗi đăng nhập: ${error.message}`, "error");
    } finally {
        setButtonLoading(button, false);
    }
}

// Trả về true nếu tài khoản cần xác thực 2 bước (đã mở modal nhập mã), false nếu không cần.
async function checkAndPromptMfa() {
    const { data, error } = await supabaseClient.auth.mfa.getAuthenticatorAssuranceLevel();
    if (error) throw error;

    if (data?.nextLevel === "aal2" && data?.currentLevel !== "aal2") {
        openModal("mfaChallengeModal");
        setTimeout(() => document.getElementById("mfaLoginCode")?.focus(), 100);
        return true;
    }
    return false;
}

async function confirmMfaLogin() {
    const code = document.getElementById("mfaLoginCode").value.trim();
    if (!code || code.length < 6) return showToast("Nhập đủ mã 6 số nhé.", "warning");

    const button = document.getElementById("btnConfirmMfaLogin");
    setButtonLoading(button, true, "Đang xác thực...");
    try {
        const { data: factorsData, error: factorsError } = await supabaseClient.auth.mfa.listFactors();
        if (factorsError) throw factorsError;
        const factor = factorsData?.totp?.[0];
        if (!factor) throw new Error("Không tìm thấy phương thức xác thực 2 bước.");

        const { data: challenge, error: challengeError } = await supabaseClient.auth.mfa.challenge({ factorId: factor.id });
        if (challengeError) throw challengeError;

        const { error: verifyError } = await supabaseClient.auth.mfa.verify({
            factorId: factor.id,
            challengeId: challenge.id,
            code
        });
        if (verifyError) throw verifyError;

        document.getElementById("mfaLoginCode").value = "";
        closeModal("mfaChallengeModal");

        const { data: sessionData } = await supabaseClient.auth.getSession();
        await setupSession(sessionData.session.user);
    } catch (error) {
        showToast(`Mã xác thực không đúng: ${getErrorMessage(error)}`, "error");
    } finally {
        setButtonLoading(button, false);
    }
}

async function cancelMfaLogin() {
    document.getElementById("mfaLoginCode").value = "";
    closeModal("mfaChallengeModal");
    await supabaseClient.auth.signOut();
    clearLocalSession();
    showAuth();
}

// ==================== 2FA / MFA (Google Authenticator) ====================
function getErrorMessage(error) {
    console.error("[MFA error]", error); // Luôn log ra console để xem chi tiết thật khi debug
    if (!error) return "Lỗi không xác định.";
    if (typeof error === "string") return error;
    return error.message || error.error_description || error.msg || error.code
        || (() => { try { return JSON.stringify(error); } catch (_) { return "Lỗi không xác định."; } })();
}

function openModal(id) { document.getElementById(id)?.classList.add("open"); refreshIcons(); }
function closeModal(id) { document.getElementById(id)?.classList.remove("open"); }

async function openSecurityModal() {
    openModal("securityModal");
    const statusText = document.getElementById("mfaStatusText");
    const badge = document.getElementById("mfaStatusBadge");
    const btnEnable = document.getElementById("btnEnableMfa");
    const btnDisable = document.getElementById("btnDisableMfa");

    statusText.textContent = "Đang kiểm tra trạng thái...";
    try {
        const { data, error } = await supabaseClient.auth.mfa.listFactors();
        if (error) throw error;
        const verified = (data?.totp || []).find(f => f.status === "verified");

        if (verified) {
            statusText.textContent = "Tài khoản của bạn đang được bảo vệ bằng Google Authenticator.";
            badge.textContent = "Đang bật"; badge.className = "mfa-badge on";
            btnEnable.style.display = "none"; btnDisable.style.display = "block";
        } else {
            statusText.textContent = "Bật để yêu cầu mã Google Authenticator mỗi khi đăng nhập lại.";
            badge.textContent = "Đang tắt"; badge.className = "mfa-badge off";
            btnEnable.style.display = "block"; btnDisable.style.display = "none";
        }
    } catch (error) {
        statusText.textContent = `Không thể tải trạng thái: ${error.message}`;
    }
}

async function startMfaEnroll() {
    const button = document.getElementById("btnEnableMfa");
    setButtonLoading(button, true, "Đang tạo mã...");
    try {
        // Dọn các factor "unverified" còn sót lại từ lần bấm dở trước đó, tránh lỗi "friendly name already exists".
        const { data: existing } = await supabaseClient.auth.mfa.listFactors();
        const leftovers = (existing?.totp || []).filter(f => f.status !== "verified");
        for (const f of leftovers) {
            await supabaseClient.auth.mfa.unenroll({ factorId: f.id }).catch(() => {});
        }

        const { data, error } = await supabaseClient.auth.mfa.enroll({ factorType: "totp" });
        if (error) throw error;

        document.getElementById("mfaQrHolder").innerHTML = data.totp.qr_code;
        document.getElementById("mfaSecretHolder").innerHTML =
            `Không quét được? Nhập thủ công mã này trong Google Authenticator:<br><strong>${escapeHtml(data.totp.secret)}</strong>`;
        document.getElementById("mfaEnrollCode").value = "";
        document.getElementById("mfaEnrollModal").dataset.factorId = data.id;

        closeModal("securityModal");
        openModal("mfaEnrollModal");
        refreshIcons();
    } catch (error) {
        showToast(`Không thể tạo mã 2FA: ${getErrorMessage(error)}`, "error");
    } finally {
        setButtonLoading(button, false);
    }
}

async function confirmMfaEnroll() {
    const code = document.getElementById("mfaEnrollCode").value.trim();
    const factorId = document.getElementById("mfaEnrollModal").dataset.factorId;
    if (!code || code.length < 6) return showToast("Nhập đủ mã 6 số nhé.", "warning");
    if (!factorId) return showToast("Thiếu thông tin đăng ký, hãy thử bật lại.", "error");

    const button = document.getElementById("btnConfirmMfaEnroll");
    setButtonLoading(button, true, "Đang xác nhận...");
    try {
        const { data: challenge, error: challengeError } = await supabaseClient.auth.mfa.challenge({ factorId });
        if (challengeError) throw challengeError;

        const { error: verifyError } = await supabaseClient.auth.mfa.verify({
            factorId,
            challengeId: challenge.id,
            code
        });
        if (verifyError) throw verifyError;

        showToast("🎉 Đã bật xác thực 2 bước thành công!", "success");
        closeModal("mfaEnrollModal");
    } catch (error) {
        showToast(`Mã xác nhận không đúng: ${getErrorMessage(error)}`, "error");
    } finally {
        setButtonLoading(button, false);
    }
}

async function disableMfa() {
    if (!confirm("Tắt xác thực 2 bước? Lần đăng nhập sau bạn sẽ chỉ cần email/mật khẩu.")) return;

    const button = document.getElementById("btnDisableMfa");
    setButtonLoading(button, true, "Đang tắt...");
    try {
        const { data, error } = await supabaseClient.auth.mfa.listFactors();
        if (error) throw error;
        const verified = (data?.totp || []).find(f => f.status === "verified");
        if (!verified) throw new Error("Không tìm thấy phương thức 2FA đang bật.");

        const { error: unenrollError } = await supabaseClient.auth.mfa.unenroll({ factorId: verified.id });
        if (unenrollError) throw unenrollError;

        showToast("Đã tắt xác thực 2 bước.", "info");
        await openSecurityModal();
    } catch (error) {
        showToast(`Không thể tắt 2FA: ${getErrorMessage(error)}`, "error");
    } finally {
        setButtonLoading(button, false);
    }
}

async function setupSession(authUser) {
    currentUser = await resolveAppUserProfile(authUser, authUser?.email?.split("@")[0]);
    localStorage.setItem("currentUser", JSON.stringify(currentUser));
    await enterDashboard();
    showToast(`Đăng nhập thành công: ${currentUser.username}`, "success");
}

async function enterDashboard() {
    await requireActiveSession();
    document.getElementById("authSection").style.display = "none";
    document.getElementById("dashboardSection").style.display = "block";
    updateUserUI();
    goToOverview(document.querySelector(".nav-item"));

    await Promise.all([layDuLieu(), layThungRac(false)]);
    updateStats(cachedItems, cachedTrashItems);

    if (currentUser?.role === "admin") await layToanBoDuLieu();
    else document.getElementById("adminDashboard").style.display = "none";

    refreshIcons();
}

function showAuth() {
    document.getElementById("authSection").style.display = "grid";
    document.getElementById("dashboardSection").style.display = "none";
}

async function dangXuat() {
    await supabaseClient.auth.signOut();
    clearLocalSession();
    editingItemId = null;
    aiChatHistory = [];
    document.getElementById("aiChatPanel")?.classList.remove("open");
    closeNotifications();
    cancelEdit();
    showAuth();
    showToast("Đã đăng xuất tài khoản.", "info");
}

function updateUserUI() {
    const username = currentUser?.username || "Người dùng";
    const role = currentUser?.role || "user";
    document.getElementById("welcome").innerHTML = `Xin chào <strong>${escapeHtml(username)}</strong> (${escapeHtml(role)}) 👋`;
    document.getElementById("sidebarUserName").textContent = username;
    document.getElementById("sidebarAvatar").textContent = username.charAt(0).toUpperCase() || "U";
}

// ==================== UI HELPERS ====================
function activateMenuItem(button) {
    document.querySelectorAll(".nav-item").forEach(item => item.classList.remove("active"));
    button?.classList.add("active");
}

function revealOverviewSections() {
    document.querySelectorAll(".overview-section").forEach(section => {
        if (section.id === "adminDashboard" && currentUser?.role !== "admin") {
            section.style.display = "none";
        } else {
            section.style.removeProperty("display");
        }
    });

    const trashSection = document.getElementById("trashSection");
    if (trashSection) trashSection.style.display = "none";
}

function scrollPageToTop() {
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    window.scrollTo(0, 0);

    const mainArea = document.querySelector(".main-area");
    if (mainArea && typeof mainArea.scrollTo === "function") {
        mainArea.scrollTo({ top: 0, left: 0, behavior: "auto" });
    }
}

function goToOverview(button = null) {
    closeNotifications();
    activateMenuItem(button || document.querySelector(".nav-item"));
    revealOverviewSections();

    window.requestAnimationFrame(() => {
        scrollPageToTop();
        window.setTimeout(scrollPageToTop, 80);
    });
}

function showOverview(button = null, targetId = null) {
    if (!targetId || targetId === "topbarArea") {
        goToOverview(button);
        return;
    }

    closeNotifications();
    if (button) {
        activateMenuItem(button);
    } else {
        const navItems = document.querySelectorAll(".nav-item");
        const index = targetId === "storageListCard" ? 1 : targetId === "composerSection" ? 2 : 0;
        activateMenuItem(navItems[index] || navItems[0]);
    }

    revealOverviewSections();
    window.requestAnimationFrame(() => scrollToSection(targetId));
}

async function openTrashView(button) {
    activateMenuItem(button);
    document.querySelectorAll(".overview-section").forEach(section => section.style.display = "none");
    const trashSection = document.getElementById("trashSection");
    trashSection.style.display = "block";
    await layThungRac(true);
    scrollToSection("trashSection");
}

function scrollToSection(id) {
    if (id === "topbarArea") {
        window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
        return;
    }

    const element = document.getElementById(id);
    if (!element) return;

    const topbarHeight = document.getElementById("topbarArea")?.offsetHeight || 0;
    const destination = Math.max(0, element.getBoundingClientRect().top + window.scrollY - topbarHeight - 18);
    window.scrollTo({ top: destination, left: 0, behavior: "smooth" });
}

function focusCreateForm() {
    setTimeout(() => document.getElementById("txtNoiDung")?.focus(), 250);
}

function focusSearch() {
    showOverview(null, "storageListCard");
    setTimeout(() => document.getElementById("searchInput")?.focus(), 250);
}

// ==================== NOTIFICATIONS ====================
function getNotificationStorageKey() {
    const owner = currentUser?.auth_id || currentUser?.id || currentUser?.username || "guest";
    return `saas-storage-notifications-read-at:${owner}`;
}

function getNotificationsReadAt() {
    return Number(localStorage.getItem(getNotificationStorageKey()) || 0);
}

function buildNotifications() {
    const items = [];

    [...cachedItems]
        .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
        .slice(0, 4)
        .forEach(item => {
            const display = getItemDisplay(item);
            const isFile = Boolean(item.file_url);
            items.push({
                id: `active-${item.id}`,
                type: isFile ? "file" : "note",
                icon: isFile ? "file-up" : "notebook-tabs",
                title: isFile ? "Tệp đã được lưu" : "Ghi chú đã được tạo",
                message: display.title,
                timestamp: new Date(item.created_at || 0).getTime(),
                target: "storageListCard"
            });
        });

    [...cachedTrashItems]
        .sort((a, b) => new Date(b.deleted_at || 0) - new Date(a.deleted_at || 0))
        .slice(0, 2)
        .forEach(item => {
            const display = getItemDisplay(item);
            items.push({
                id: `trash-${item.id}`,
                type: "trash",
                icon: "trash-2",
                title: "Đã chuyển vào thùng rác",
                message: display.title,
                timestamp: new Date(item.deleted_at || 0).getTime(),
                target: "trashSection"
            });
        });

    const usedBytes = [...cachedItems, ...cachedTrashItems]
        .reduce((sum, item) => sum + Number(item.file_size || 0), 0);
    const usedPercent = TOTAL_QUOTA ? (usedBytes / TOTAL_QUOTA) * 100 : 0;

    if (usedPercent >= 80) {
        const latestTimestamp = Math.max(0, ...items.map(item => item.timestamp || 0));
        items.push({
            id: "storage-warning",
            type: "warning",
            icon: "hard-drive",
            title: "Dung lượng sắp đầy",
            message: `Bạn đã sử dụng ${usedPercent.toFixed(1)}% dung lượng lưu trữ.`,
            timestamp: latestTimestamp,
            target: "topbarArea"
        });
    }

    return items.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)).slice(0, 7);
}

function updateNotifications() {
    const panel = document.getElementById("notificationPanel");
    const list = document.getElementById("notificationList");
    const badge = document.getElementById("notificationBadge");
    const summary = document.getElementById("notificationSummary");
    if (!panel || !list || !badge || !summary) return;

    notificationItems = buildNotifications();
    const readAt = getNotificationsReadAt();
    const unreadCount = notificationItems.filter(item => (item.timestamp || 0) > readAt).length;

    badge.textContent = unreadCount > 9 ? "9+" : String(unreadCount);
    badge.style.display = unreadCount ? "grid" : "none";
    summary.textContent = unreadCount ? `${unreadCount} thông báo chưa đọc` : "Không có thông báo mới";

    if (!notificationItems.length) {
        list.innerHTML = `
            <div class="notification-empty">
                <i data-lucide="bell-off" size="26"></i>
                <strong>Chưa có thông báo</strong>
                <span>Các hoạt động mới trong kho dữ liệu sẽ xuất hiện tại đây.</span>
            </div>`;
        refreshIcons();
        return;
    }

    list.innerHTML = notificationItems.map(item => {
        const unread = (item.timestamp || 0) > readAt;
        const timeText = item.timestamp
            ? new Date(item.timestamp).toLocaleString("vi-VN")
            : "";
        return `
            <button class="notification-item ${unread ? "unread" : ""}" type="button"
                    onclick="openNotificationTarget('${escapeHtml(item.target)}')">
                <span class="notification-item-icon ${escapeHtml(item.type)}">
                    <i data-lucide="${escapeHtml(item.icon)}" size="17"></i>
                </span>
                <span class="notification-item-content">
                    <strong>${escapeHtml(item.title)}</strong>
                    <span>${escapeHtml(item.message)}</span>
                    <small>${escapeHtml(timeText)}</small>
                </span>
                ${unread ? '<span class="notification-unread-dot"></span>' : ""}
            </button>`;
    }).join("");

    refreshIcons();
}

function toggleNotifications(event, force = null) {
    event?.preventDefault();
    event?.stopPropagation();

    const panel = document.getElementById("notificationPanel");
    const button = document.getElementById("notificationButton");
    if (!panel || !button) return;

    notificationsOpen = force === null ? !notificationsOpen : Boolean(force);
    panel.classList.toggle("open", notificationsOpen);
    button.setAttribute("aria-expanded", String(notificationsOpen));

    if (notificationsOpen) {
        updateNotifications();
    }
}

function closeNotifications() {
    notificationsOpen = false;
    document.getElementById("notificationPanel")?.classList.remove("open");
    document.getElementById("notificationButton")?.setAttribute("aria-expanded", "false");
}

function markAllNotificationsRead(event) {
    event?.preventDefault();
    event?.stopPropagation();
    localStorage.setItem(getNotificationStorageKey(), String(Date.now()));
    updateNotifications();
}

function openNotificationTarget(target) {
    markAllNotificationsRead();
    closeNotifications();

    if (target === "trashSection") {
        const trashButton = document.querySelectorAll(".nav-item")[4];
        openTrashView(trashButton);
        return;
    }

    showOverview(null, target || "topbarArea");
}

function updateCurrentDate() {
    const date = new Date().toLocaleDateString("vi-VN", {
        weekday: "long",
        day: "2-digit",
        month: "long",
        year: "numeric"
    });
    document.getElementById("currentDateText").textContent = date.charAt(0).toUpperCase() + date.slice(1);
}

function refreshIcons() {
    if (window.lucide) lucide.createIcons();
}

function setButtonLoading(button, loading, loadingText = "Đang xử lý...") {
    if (!button) return;
    if (loading) {
        button.dataset.originalHtml = button.innerHTML;
        button.disabled = true;
        button.innerHTML = `<i data-lucide="loader" size="16" class="animate-spin"></i>${escapeHtml(loadingText)}`;
    } else {
        button.disabled = false;
        if (button.dataset.originalHtml) button.innerHTML = button.dataset.originalHtml;
    }
    refreshIcons();
}

function showToast(message, type = "success") {
    const container = document.getElementById("toast-container");
    if (!container) return;
    const icons = { success: "check-circle", error: "circle-alert", info: "info", warning: "triangle-alert" };
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span class="toast-icon"><i data-lucide="${icons[type] || icons.success}" size="18"></i></span><span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);
    refreshIcons();
    setTimeout(() => toast.remove(), 3400);
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function formatBytes(bytes, decimals = 2) {
    const value = Number(bytes || 0);
    if (!value) return "0 Bytes";
    const units = ["Bytes", "KB", "MB", "GB", "TB"];
    const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
    return `${parseFloat((value / 1024 ** index).toFixed(decimals))} ${units[index]}`;
}

function normalizeCategory(category) {
    const value = String(category || "khác").trim().toLowerCase();
    return CATEGORY_CONFIG[value] ? value : "khác";
}

function getItemDisplay(item) {
    const raw = String(item.noi_dung || "").trim();
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const defaultAttachment = /^đính kèm file:/i.test(raw);
    const title = item.file_name || lines[0] || "Ghi chú không có tiêu đề";
    let description = "";
    if (item.file_name) description = defaultAttachment ? "" : raw;
    else description = lines.length > 1 ? lines.slice(1).join("\n") : "";
    return { title, description };
}

function getFileKind(item) {
    const name = String(item.file_name || "").toLowerCase();
    const type = String(item.file_type || "").toLowerCase();
    if (name.endsWith(".pdf") || type.includes("pdf")) return { css: "pdf", label: "PDF" };
    if (/\.(doc|docx)$/i.test(name)) return { css: "doc", label: "W" };
    if (type.startsWith("image/") || /\.(png|jpg|jpeg|gif|webp)$/i.test(name)) return { css: "image", label: "IMG" };
    return { css: "text", label: item.file_url ? "FILE" : "NOTE" };
}

function isDeletedColumnError(error) {
    return /deleted_at/i.test(error?.message || "") && /(column|schema cache|does not exist)/i.test(error?.message || "");
}

function notifyDeletedColumnMissing() {
    if (deletedColumnWarningShown) return;
    deletedColumnWarningShown = true;
    showToast("Chưa có cột deleted_at. Hãy chạy file supabase-trash.sql trong Supabase trước.", "error");
}

// ==================== FILE INPUT ====================
function handleFileSelect() {
    const input = document.getElementById("fileInput");
    const file = input?.files?.[0];
    const preview = document.getElementById("selectedFilePreview");
    if (!file) return clearFileSelection();

    document.getElementById("fileNameLabel").textContent = file.name;
    document.getElementById("fileSizeLabel").textContent = formatBytes(file.size);
    preview.style.display = "flex";
    refreshIcons();
}

function clearFileSelection(event) {
    event?.preventDefault();
    event?.stopPropagation();
    const input = document.getElementById("fileInput");
    if (input) input.value = "";
    document.getElementById("fileNameLabel").textContent = "Tên tệp";
    document.getElementById("fileSizeLabel").textContent = "";
    document.getElementById("selectedFilePreview").style.display = "none";
}

async function getAuthenticatedStorageOwner() {
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw new Error(`Không thể kiểm tra phiên đăng nhập: ${error.message}`);

    const authUserId = data?.session?.user?.id || currentUser?.auth_id;
    if (!authUserId) {
        throw new Error("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại trước khi thao tác với tệp.");
    }
    return authUserId;
}

async function ensureAuthenticatedDbSession() {
    return requireActiveSession();
}

async function uploadFile(file) {
    const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_") || "file";
    const ownerFolder = await getAuthenticatedStorageOwner();
    const path = `${ownerFolder}/${Date.now()}_${cleanName}`;

    const { error } = await supabaseClient.storage
        .from(BUCKET_NAME)
        .upload(path, file, {
            cacheControl: "3600",
            upsert: false,
            contentType: file.type || undefined
        });

    if (error) throw new Error(`Không thể tải tệp lên: ${error.message}`);

    // Vẫn lưu URL để tương thích với dữ liệu hiện tại. Khi tải xuống, ứng dụng
    // sẽ tách path và gọi Storage API, nên dùng được cho cả bucket public/private.
    const { data } = supabaseClient.storage.from(BUCKET_NAME).getPublicUrl(path);
    return { path, url: data.publicUrl, name: file.name, type: file.type, size: file.size };
}

function getStoragePathFromPublicUrl(url) {
    if (!url) return null;

    let cleanUrl = String(url).trim();
    try {
        cleanUrl = decodeURIComponent(cleanUrl);
    } catch (_) {
        // Giữ nguyên URL nếu có ký tự mã hóa không hợp lệ.
    }

    cleanUrl = cleanUrl.split("?")[0].split("#")[0];
    const encodedBucket = encodeURIComponent(BUCKET_NAME);
    const markers = [
        `/storage/v1/object/public/${BUCKET_NAME}/`,
        `/storage/v1/object/sign/${BUCKET_NAME}/`,
        `/storage/v1/object/authenticated/${BUCKET_NAME}/`,
        `/storage/v1/object/public/${encodedBucket}/`,
        `/storage/v1/object/sign/${encodedBucket}/`,
        `/storage/v1/object/authenticated/${encodedBucket}/`,
        `/${BUCKET_NAME}/`
    ];

    for (const marker of markers) {
        const index = cleanUrl.indexOf(marker);
        if (index !== -1) {
            const path = cleanUrl.slice(index + marker.length).replace(/^\/+/, "");
            return path || null;
        }
    }

    // Tương thích trường hợp database đã lưu trực tiếp object path.
    if (!/^https?:\/\//i.test(cleanUrl) && cleanUrl.includes("/")) {
        return cleanUrl.replace(/^\/+/, "");
    }
    return null;
}

async function removeStorageFile(fileUrl) {
    const path = getStoragePathFromPublicUrl(fileUrl);
    if (!path) return;
    const { error } = await supabaseClient.storage.from(BUCKET_NAME).remove([path]);
    if (error) throw new Error(`Không thể xóa tệp khỏi Storage: ${error.message}`);
}

async function downloadFile(fileUrl, fileName) {
    if (!fileUrl) {
        showToast("Mục này không có tệp đính kèm.", "warning");
        return;
    }

    const path = getStoragePathFromPublicUrl(fileUrl);
    if (!path) {
        showToast("Không xác định được đường dẫn tệp trong Supabase Storage.", "error");
        return;
    }

    showToast("Đang chuẩn bị tệp tải xuống...", "info");

    try {
        await getAuthenticatedStorageOwner();

        // Cách ổn định nhất: tải file thành Blob rồi tạo URL nội bộ.
        // Cách này không phụ thuộc thuộc tính download trên URL khác domain.
        const { data: fileBlob, error: downloadError } = await supabaseClient.storage
            .from(BUCKET_NAME)
            .download(path);

        if (!downloadError && fileBlob) {
            triggerBlobDownload(fileBlob, fileName || path.split("/").pop() || "download");
            showToast("Đã bắt đầu tải tệp.", "success");
            return;
        }

        console.warn("Storage download failed, trying signed URL:", downloadError);

        // Dự phòng: tạo signed URL có Content-Disposition download.
        const { data: signedData, error: signedError } = await supabaseClient.storage
            .from(BUCKET_NAME)
            .createSignedUrl(path, 120, {
                download: fileName || true
            });

        if (signedError || !signedData?.signedUrl) {
            const detail = downloadError?.message || signedError?.message || "Không rõ nguyên nhân";
            throw new Error(detail);
        }

        triggerDownload(signedData.signedUrl, fileName);
        showToast("Đã tạo liên kết tải tệp.", "success");
    } catch (error) {
        console.error("Download error:", error);
        showToast(
            `Không tải được tệp: ${error.message}. Hãy kiểm tra quyền SELECT của bucket user-files.`,
            "error"
        );
    }
}

function triggerBlobDownload(blob, fileName) {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = fileName || "download";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

function triggerDownload(url, fileName) {
    const link = document.createElement("a");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    if (fileName) link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
}

// ==================== ACTIVE DATA CRUD ====================
async function luuDuLieu() {
    if (!currentUser) return showToast("Vui lòng đăng nhập trước.", "warning");

    const content = document.getElementById("txtNoiDung").value.trim();
    const category = document.getElementById("txtCategory").value || null;
    const file = document.getElementById("fileInput").files?.[0];
    const existing = editingItemId ? cachedItems.find(item => String(item.id) === String(editingItemId)) : null;

    if (!content && !file && !existing?.file_url) return showToast("Hãy nhập nội dung hoặc chọn tệp để lưu.", "warning");

    const button = document.getElementById("submitBtn");
    setButtonLoading(button, true, editingItemId ? "Đang cập nhật..." : "Đang lưu...");

    let uploaded = null;
    try {
        await requireActiveSession();
        if (file) uploaded = await uploadFile(file);

        const payload = {
            noi_dung: content || `Đính kèm file: ${uploaded?.name || existing?.file_name || "Tệp"}`,
            category
        };

        if (uploaded) {
            Object.assign(payload, {
                file_url: uploaded.url,
                file_name: uploaded.name,
                file_type: uploaded.type,
                file_size: uploaded.size
            });
        }

        if (editingItemId) {
            const { data: updatedRow, error } = await supabaseClient
                .from("kho_luu_tru")
                .update(payload)
                .eq("id", editingItemId)
                .eq("user_id", currentUser.id)
                .is("deleted_at", null)
                .select("*")
                .maybeSingle();
            if (error) throw error;
            if (!updatedRow) {
                throw new Error("Không có bản ghi nào được cập nhật. Hãy kiểm tra phiên đăng nhập và policy UPDATE/SELECT của RLS.");
            }
            if (uploaded && existing?.file_url && existing.file_url !== uploaded.url) await removeStorageFile(existing.file_url);
            showToast("Đã cập nhật dữ liệu.", "success");
        } else {
            const { data: insertedRow, error } = await supabaseClient
                .from("kho_luu_tru")
                .insert({
                    user_id: currentUser.id,
                    user_name: currentUser.username,
                    ...payload,
                    file_url: uploaded?.url || null,
                    file_name: uploaded?.name || null,
                    file_type: uploaded?.type || null,
                    file_size: uploaded?.size || null
                })
                .select("*")
                .single();
            if (error) throw error;
            if (!insertedRow) {
                throw new Error("Supabase không trả về bản ghi vừa lưu. Hãy kiểm tra policy INSERT/SELECT của RLS.");
            }
            showToast("Đã lưu dữ liệu lên đám mây.", "success");
        }

        cancelEdit();
        await layDuLieu();
        if (currentUser.role === "admin") await layToanBoDuLieu();
    } catch (error) {
        if (uploaded?.url) {
            try { await removeStorageFile(uploaded.url); } catch (_) { /* tránh che lỗi chính */ }
        }
        if (isDeletedColumnError(error)) notifyDeletedColumnMissing();
        else showToast(`Lỗi lưu dữ liệu: ${error.message}`, "error");
    } finally {
        setButtonLoading(button, false);
        if (!editingItemId) {
            button.innerHTML = `<i data-lucide="save" size="16"></i>Lưu dữ liệu`;
            refreshIcons();
        }
    }
}

async function layDuLieu() {
    if (!currentUser) return;
    const list = document.getElementById("danhSachItems");
    list.innerHTML = `<div class="empty-state">Đang tải dữ liệu...</div>`;

    const { data, error } = await supabaseClient
        .from("kho_luu_tru")
        .select("*")
        .eq("user_id", currentUser.id)
        .is("deleted_at", null)
        .order("created_at", { ascending: false });

    if (error) {
        if (isDeletedColumnError(error)) notifyDeletedColumnMissing();
        list.innerHTML = `<div class="empty-state"><p>Không thể tải dữ liệu.</p><small>${escapeHtml(error.message)}</small></div>`;
        return;
    }

    cachedItems = data || [];
    filterDuLieu();
    updateStats(cachedItems, cachedTrashItems);
}

function filterDuLieu() {
    const keyword = document.getElementById("searchInput")?.value.trim().toLowerCase() || "";
    const category = document.getElementById("toolbarCategory")?.value || selectedCategoryTag || "all";
    const sort = document.getElementById("sortSelect")?.value || "newest";
    selectedCategoryTag = category;

    let items = cachedItems.filter(item => {
        const display = getItemDisplay(item);
        const haystack = [display.title, display.description, item.category, item.file_name, item.ai_summary].join(" ").toLowerCase();
        return (!keyword || haystack.includes(keyword)) && (category === "all" || normalizeCategory(item.category) === category);
    });

    items = sortItems(items, sort);
    renderList(items);
}

function sortItems(items, sort) {
    const copy = [...items];
    const titleOf = item => getItemDisplay(item).title.localeCompare("", "vi");
    if (sort === "oldest") copy.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
    else if (sort === "az") copy.sort((a, b) => getItemDisplay(a).title.localeCompare(getItemDisplay(b).title, "vi"));
    else if (sort === "za") copy.sort((a, b) => getItemDisplay(b).title.localeCompare(getItemDisplay(a).title, "vi"));
    else if (sort === "size_desc") copy.sort((a, b) => Number(b.file_size || 0) - Number(a.file_size || 0));
    else copy.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return copy;
}

function renderList(items) {
    const list = document.getElementById("danhSachItems");
    if (!items.length) {
        list.innerHTML = `<div class="empty-state"><i data-lucide="database" size="38"></i><p>Chưa có dữ liệu phù hợp.</p><small>Hãy tạo ghi chú hoặc tải tệp lên để bắt đầu.</small></div>`;
        refreshIcons();
        return;
    }

    const groups = { "học tập": [], "công việc": [], "sáng tạo": [], "khác": [] };
    items.forEach(item => groups[normalizeCategory(item.category)].push(item));

    list.innerHTML = Object.entries(groups)
        .filter(([, groupItems]) => groupItems.length)
        .map(([category, groupItems]) => renderCategoryGroup(category, groupItems))
        .join("");
    refreshIcons();
}

function renderCategoryGroup(category, items) {
    const config = CATEGORY_CONFIG[category];
    const fileCount = items.filter(item => item.file_url).length;
    return `
        <section class="category-group" data-category="${escapeHtml(category)}">
            <div class="category-group-header">
                <div class="category-heading-left">
                    <span class="category-icon ${config.css}"><i data-lucide="${config.icon}" size="22"></i></span>
                    <div class="category-name-row">
                        <h3>${config.label}</h3>
                        <span class="count-pill">${items.length} ghi chú · ${fileCount} tệp</span>
                    </div>
                </div>
                <div class="category-header-actions">
                    <button class="add-category-btn" type="button" onclick="addToCategory('${category}')">＋ Thêm mới</button>
                    <button class="collapse-btn" type="button" onclick="toggleCategoryGroup(this)" title="Thu gọn"><i data-lucide="chevron-up" size="18"></i></button>
                </div>
            </div>
            <div class="category-items">${items.map(renderDataRow).join("")}</div>
        </section>`;
}

function renderDataRow(item) {
    const idArg = JSON.stringify(item.id);
    const display = getItemDisplay(item);
    const kind = getFileKind(item);
    const created = item.created_at ? new Date(item.created_at).toLocaleString("vi-VN") : "";
    const meta = [item.file_url ? formatBytes(item.file_size) : "Ghi chú", created].filter(Boolean).join(" · ");
    const summary = item.ai_summary
        ? `<strong>AI tóm tắt:</strong> ${escapeHtml(item.ai_summary)}`
        : escapeHtml(display.description || "Chưa có tóm tắt AI. Bấm biểu tượng ✨ để tạo tóm tắt.");
    const urlArg = JSON.stringify(item.file_url || "");
    const nameArg = JSON.stringify(item.file_name || display.title);

    return `
        <article class="data-row" id="card-${escapeHtml(item.id)}">
            <div class="file-main">
                <span class="file-type-icon ${kind.css}">${kind.label}</span>
                <div class="file-meta">
                    <strong title="${escapeHtml(display.title)}">${escapeHtml(display.title)}</strong>
                    <small>${escapeHtml(meta)}</small>
                </div>
            </div>
            <div class="ai-summary-box">${summary}</div>
            <div class="row-actions">
                ${item.file_url ? `<button class="action-btn download" type="button" onclick='downloadFile(${urlArg}, ${nameArg})' title="Tải xuống"><i data-lucide="download" size="17"></i></button>` : ""}
                <button class="action-btn ai" type="button" onclick="tomTatAI(${idArg}, this)" title="Tóm tắt AI"><i data-lucide="sparkles" size="17"></i></button>
                <button class="action-btn edit" type="button" onclick="startEdit(${idArg})" title="Chỉnh sửa"><i data-lucide="pencil" size="17"></i></button>
                <button class="action-btn copy" type="button" onclick="saoChep(${idArg}, this)" title="Sao chép"><i data-lucide="copy" size="17"></i></button>
                <button class="action-btn delete" type="button" onclick="xoaDuLieu(${idArg})" title="Chuyển vào thùng rác"><i data-lucide="trash-2" size="17"></i></button>
            </div>
        </article>`;
}

function toggleCategoryGroup(button) {
    button.closest(".category-group")?.classList.toggle("collapsed");
}

function addToCategory(category) {
    showOverview(null, "composerSection");
    document.getElementById("txtCategory").value = category;
    focusCreateForm();
}

function startEdit(id) {
    const item = cachedItems.find(row => String(row.id) === String(id));
    if (!item) return showToast("Không tìm thấy dữ liệu cần sửa.", "error");
    editingItemId = item.id;
    document.getElementById("txtNoiDung").value = item.noi_dung || "";
    document.getElementById("txtCategory").value = normalizeCategory(item.category);
    document.getElementById("charCount").textContent = `${String(item.noi_dung || "").length} ký tự`;
    document.getElementById("cancelEditBtn").style.display = "inline-flex";
    document.getElementById("submitBtn").innerHTML = `<i data-lucide="save" size="16"></i>Cập nhật dữ liệu`;
    showOverview(null, "composerSection");
    focusCreateForm();
    refreshIcons();
}

function cancelEdit() {
    editingItemId = null;
    const content = document.getElementById("txtNoiDung");
    const category = document.getElementById("txtCategory");
    if (content) content.value = "";
    if (category) category.value = "";
    document.getElementById("charCount").textContent = "0 ký tự";
    document.getElementById("cancelEditBtn").style.display = "none";
    document.getElementById("submitBtn").innerHTML = `<i data-lucide="save" size="16"></i>Lưu dữ liệu`;
    clearFileSelection();
    refreshIcons();
}

async function saoChep(id, button) {
    const item = cachedItems.find(row => String(row.id) === String(id));
    if (!item) return;
    const display = getItemDisplay(item);
    const text = [display.title, item.noi_dung, item.file_name, item.ai_summary].filter(Boolean).join("\n");
    try {
        await navigator.clipboard.writeText(text);
        showToast("Đã sao chép nội dung.", "success");
        const old = button.innerHTML;
        button.innerHTML = `<i data-lucide="check" size="17"></i>`;
        refreshIcons();
        setTimeout(() => { button.innerHTML = old; refreshIcons(); }, 1200);
    } catch (error) {
        showToast(`Không thể sao chép: ${error.message}`, "error");
    }
}

async function xoaDuLieu(id) {
    if (!currentUser) return showToast("Vui lòng đăng nhập lại trước khi xóa.", "warning");
    if (!confirm("Chuyển mục này vào thùng rác? Bạn có thể khôi phục lại sau.")) return;

    const card = document.getElementById(`card-${id}`);
    const originalItem = cachedItems.find(item => String(item.id) === String(id));
    card?.classList.add("removing");

    try {
        await ensureAuthenticatedDbSession();
        const deletedAt = new Date().toISOString();

        // select() giúp phát hiện trường hợp UPDATE bị RLS chặn nhưng Supabase không trả lỗi.
        const { data: updatedItem, error } = await supabaseClient
            .from("kho_luu_tru")
            .update({ deleted_at: deletedAt })
            .eq("id", id)
            .eq("user_id", currentUser.id)
            .is("deleted_at", null)
            .select("*")
            .maybeSingle();

        if (error) throw error;
        if (!updatedItem) {
            throw new Error(
                "Không có bản ghi nào được cập nhật. Nguyên nhân thường là policy UPDATE/SELECT của RLS chưa cho phép người dùng sửa dữ liệu của chính mình."
            );
        }

        // Cập nhật giao diện ngay, sau đó đồng bộ lại từ Supabase.
        cachedItems = cachedItems.filter(item => String(item.id) !== String(id));
        cachedTrashItems = [
            { ...(originalItem || updatedItem), ...updatedItem, deleted_at: updatedItem.deleted_at || deletedAt },
            ...cachedTrashItems.filter(item => String(item.id) !== String(id))
        ];
        filterDuLieu();
        updateTrashCount();
        updateStats(cachedItems, cachedTrashItems);

        if (String(editingItemId) === String(id)) cancelEdit();
        showToast("Đã chuyển mục vào thùng rác.", "warning");

        // Chạy tuần tự để tránh danh sách chính và thùng rác dùng cache cũ.
        await layDuLieu();
        await layThungRac(false);
        updateStats(cachedItems, cachedTrashItems);
    } catch (error) {
        card?.classList.remove("removing");
        if (isDeletedColumnError(error)) notifyDeletedColumnMissing();
        else showToast(`Không thể chuyển vào thùng rác: ${error.message}`, "error");
    }
}

// Tương thích với phiên bản cũ
function selectCategoryTab(category) {
    document.getElementById("toolbarCategory").value = category || "all";
    selectedCategoryTag = category || "all";
    filterDuLieu();
}
function updateCategoryTabsUI() {}

// ==================== TRASH ====================
async function layThungRac(render = true) {
    if (!currentUser) return;
    if (render) document.getElementById("trashItems").innerHTML = `<div class="empty-state">Đang tải thùng rác...</div>`;

    const { data, error } = await supabaseClient
        .from("kho_luu_tru")
        .select("*")
        .eq("user_id", currentUser.id)
        .not("deleted_at", "is", null)
        .order("deleted_at", { ascending: false });

    if (error) {
        if (isDeletedColumnError(error)) notifyDeletedColumnMissing();
        if (render) document.getElementById("trashItems").innerHTML = `<div class="empty-state"><p>Không thể tải thùng rác.</p><small>${escapeHtml(error.message)}</small></div>`;
        return;
    }

    cachedTrashItems = data || [];
    updateTrashCount();
    updateStats(cachedItems, cachedTrashItems);
    if (render) filterTrashItems();
}

function updateTrashCount() {
    const count = cachedTrashItems.length;
    const badge = document.getElementById("trashCountBadge");
    badge.textContent = count;
    badge.style.display = count ? "inline-grid" : "none";
    document.getElementById("trashHeaderCount").textContent = `${count} mục`;
    document.getElementById("emptyTrashBtn").disabled = count === 0;
}

function filterTrashItems() {
    const keyword = document.getElementById("trashSearchInput")?.value.trim().toLowerCase() || "";
    const sort = document.getElementById("trashSortSelect")?.value || "deleted_newest";
    let items = cachedTrashItems.filter(item => {
        const display = getItemDisplay(item);
        return [display.title, item.noi_dung, item.file_name, item.category].join(" ").toLowerCase().includes(keyword);
    });

    if (sort === "deleted_oldest") items.sort((a, b) => new Date(a.deleted_at) - new Date(b.deleted_at));
    else if (sort === "az") items.sort((a, b) => getItemDisplay(a).title.localeCompare(getItemDisplay(b).title, "vi"));
    else items.sort((a, b) => new Date(b.deleted_at) - new Date(a.deleted_at));
    renderTrash(items);
}

function renderTrash(items) {
    const container = document.getElementById("trashItems");
    if (!items.length) {
        container.innerHTML = `<div class="empty-state"><i data-lucide="trash-2" size="38"></i><p>Thùng rác đang trống.</p><small>Các mục bạn xóa sẽ xuất hiện ở đây.</small></div>`;
        refreshIcons();
        return;
    }

    container.innerHTML = items.map(item => {
        const idArg = JSON.stringify(item.id);
        const display = getItemDisplay(item);
        const deletedTime = item.deleted_at ? new Date(item.deleted_at).toLocaleString("vi-VN") : "";
        const info = [CATEGORY_CONFIG[normalizeCategory(item.category)].label, item.file_url ? formatBytes(item.file_size) : "Ghi chú"].join(" · ");
        return `
            <article class="trash-row" id="trash-card-${escapeHtml(item.id)}">
                <div class="trash-row-main">
                    <span class="trash-file-icon"><i data-lucide="file-x-2" size="19"></i></span>
                    <div class="trash-row-meta">
                        <strong title="${escapeHtml(display.title)}">${escapeHtml(display.title)}</strong>
                        <small>${escapeHtml(info)}</small>
                    </div>
                </div>
                <div class="trash-deleted-time">Đã xóa: ${escapeHtml(deletedTime)}</div>
                <div class="trash-row-actions">
                    <button class="action-btn restore" type="button" onclick="khoiPhucDuLieu(${idArg})" title="Khôi phục"><i data-lucide="rotate-ccw" size="17"></i></button>
                    <button class="action-btn permanent" type="button" onclick="xoaVinhVien(${idArg})" title="Xóa vĩnh viễn"><i data-lucide="trash-2" size="17"></i></button>
                </div>
            </article>`;
    }).join("");
    refreshIcons();
}

async function khoiPhucDuLieu(id) {
    try {
        await ensureAuthenticatedDbSession();
        const { data: restoredItem, error } = await supabaseClient
            .from("kho_luu_tru")
            .update({ deleted_at: null })
            .eq("id", id)
            .eq("user_id", currentUser.id)
            .not("deleted_at", "is", null)
            .select("*")
            .maybeSingle();

        if (error) throw error;
        if (!restoredItem) {
            throw new Error("Không có bản ghi nào được khôi phục. Hãy kiểm tra policy UPDATE/SELECT của RLS.");
        }

        cachedTrashItems = cachedTrashItems.filter(item => String(item.id) !== String(id));
        cachedItems = [restoredItem, ...cachedItems.filter(item => String(item.id) !== String(id))];
        updateTrashCount();
        filterTrashItems();
        updateStats(cachedItems, cachedTrashItems);

        showToast("Đã khôi phục dữ liệu.", "success");
        await layDuLieu();
        await layThungRac(true);
    } catch (error) {
        showToast(`Không thể khôi phục: ${error.message}`, "error");
    }
}

async function xoaVinhVien(id) {
    const item = cachedTrashItems.find(row => String(row.id) === String(id));
    if (!item) return showToast("Không tìm thấy mục trong thùng rác.", "error");
    if (!confirm("Xóa vĩnh viễn mục này? Hành động này không thể hoàn tác.")) return;

    try {
        await ensureAuthenticatedDbSession();
        if (item.file_url) await removeStorageFile(item.file_url);

        const { data: deletedRows, error } = await supabaseClient
            .from("kho_luu_tru")
            .delete()
            .eq("id", id)
            .eq("user_id", currentUser.id)
            .not("deleted_at", "is", null)
            .select("id");

        if (error) throw error;
        if (!deletedRows?.length) {
            throw new Error("Không có bản ghi nào được xóa. Hãy kiểm tra policy DELETE/SELECT của RLS.");
        }

        cachedTrashItems = cachedTrashItems.filter(row => String(row.id) !== String(id));
        updateTrashCount();
        filterTrashItems();
        updateStats(cachedItems, cachedTrashItems);
        showToast("Đã xóa vĩnh viễn dữ liệu.", "warning");
        await layThungRac(true);
    } catch (error) {
        showToast(`Không thể xóa vĩnh viễn: ${error.message}`, "error");
    }
}

async function lamRongThungRac() {
    if (!cachedTrashItems.length) return showToast("Thùng rác đang trống.", "info");
    if (!confirm(`Xóa vĩnh viễn toàn bộ ${cachedTrashItems.length} mục trong thùng rác? Hành động này không thể hoàn tác.`)) return;

    const button = document.getElementById("emptyTrashBtn");
    setButtonLoading(button, true, "Đang xóa...");
    try {
        await ensureAuthenticatedDbSession();
        const paths = cachedTrashItems.map(item => getStoragePathFromPublicUrl(item.file_url)).filter(Boolean);
        if (paths.length) {
            const { error: storageError } = await supabaseClient.storage.from(BUCKET_NAME).remove(paths);
            if (storageError) throw storageError;
        }

        const { data: deletedRows, error } = await supabaseClient
            .from("kho_luu_tru")
            .delete()
            .eq("user_id", currentUser.id)
            .not("deleted_at", "is", null)
            .select("id");
        if (error) throw error;
        if (!deletedRows?.length) {
            throw new Error("Không có bản ghi nào được xóa. Hãy kiểm tra policy DELETE/SELECT của RLS.");
        }

        cachedTrashItems = [];
        updateTrashCount();
        filterTrashItems();
        updateStats(cachedItems, cachedTrashItems);
        showToast("Đã làm trống thùng rác.", "warning");
        await layThungRac(true);
    } catch (error) {
        showToast(`Không thể làm trống thùng rác: ${error.message}`, "error");
    } finally {
        setButtonLoading(button, false);
    }
}

// ==================== STATS + ADMIN ====================
function updateStats(activeItems = [], trashItems = []) {
    const active = Array.isArray(activeItems) ? activeItems : [];
    const trash = Array.isArray(trashItems) ? trashItems : [];
    const allStored = [...active, ...trash]; // file trong thùng rác vẫn chiếm dung lượng
    const usedBytes = allStored.reduce((sum, item) => sum + Number(item.file_size || 0), 0);
    const remaining = Math.max(0, TOTAL_QUOTA - usedBytes);
    const percent = Math.min(100, (usedBytes / TOTAL_QUOTA) * 100);

    document.getElementById("statTotalNotes").textContent = active.length;
    document.getElementById("statTotalFiles").textContent = active.filter(item => item.file_url).length;
    document.getElementById("statUsedStorage").textContent = formatBytes(usedBytes);
    document.getElementById("statRemainingStorage").textContent = formatBytes(remaining);
    document.getElementById("sidebarUsedStorage").textContent = formatBytes(usedBytes);
    document.getElementById("sidebarUsagePercent").textContent = `${percent.toFixed(2)}%`;
    document.getElementById("sidebarStorageRing").style.setProperty("--progress", percent.toFixed(2));
    updateNotifications();
}

async function layToanBoDuLieu() {
    const dashboard = document.getElementById("adminDashboard");
    dashboard.style.display = "block";

    const [{ data: users, error: usersError }, { data: items, error: itemsError }] = await Promise.all([
        supabaseClient.from("app_users").select("*"),
        supabaseClient.from("kho_luu_tru").select("*").is("deleted_at", null)
    ]);
    if (usersError || itemsError) {
        console.warn(usersError || itemsError);
        return;
    }

    document.getElementById("tongUser").textContent = users?.length || 0;
    document.getElementById("tongFile").textContent = items?.filter(item => item.file_url).length || 0;
    document.getElementById("tongNote").textContent = items?.length || 0;

    const counts = {};
    (items || []).forEach(item => counts[item.user_name || "Unknown"] = (counts[item.user_name || "Unknown"] || 0) + 1);
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    document.getElementById("topUser").textContent = top ? `${top[0]} (${top[1]})` : "-";
}

// ==================== THEME ====================
function initTheme() {
    const theme = localStorage.getItem("theme") || "light";
    document.documentElement.setAttribute("data-theme", theme);
    updateThemeIcon(theme);
}

function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || "light";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("theme", next);
    updateThemeIcon(next);
}

function updateThemeIcon(theme) {
    const holder = document.getElementById("themeIcon");
    if (holder) holder.innerHTML = `<i data-lucide="${theme === "dark" ? "sun" : "moon"}" size="19"></i>`;
    refreshIcons();
}

// ==================== AI ====================

// 1. Hàm hỗ trợ format Markdown cơ bản để tin nhắn AI đẹp và dễ đọc hơn
function parseAiMarkdown(text) {
    if (!text) return "";
    return escapeHtml(text)
        .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>') // Chữ đậm
        .replace(/\*(.*?)\*/g, '<em>$1</em>')             // Chữ nghiêng
        .replace(/`([^`]+)`/g, '<code>$1</code>')         // Code block
        .replace(/\n/g, "<br>");                          // Xuống dòng
}

function toggleAiChat(force) {
    if (!currentUser) return showToast("Vui lòng đăng nhập trước khi dùng AI.", "warning");
    const panel = document.getElementById("aiChatPanel");
    const shouldOpen = typeof force === "boolean" ? force : !panel.classList.contains("open");
    panel.classList.toggle("open", shouldOpen);
    if (shouldOpen) {
        setTimeout(() => document.getElementById("aiChatInput")?.focus(), 80);
        // Nếu mở chat lần đầu mà chưa có tin nhắn, AI chủ động chào thân thiện
        const wrap = document.getElementById("aiChatMessages");
        if (wrap && wrap.children.length === 0) {
            appendAiMessage("assistant", `Chào **${currentUser.username}**! 👋 Mình là trợ lý ảo của bạn đây. Bạn cần mình tóm tắt ghi chú hay tìm kiếm tài liệu gì trong kho hôm nay không nè?`);
        }
    }
}

function handleAiChatEnter(event) {
    if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        guiTinNhanAI();
    }
}

// 2. Nâng cấp giao diện tin nhắn: Có xử lý Markdown và hiệu ứng typing tự nhiên
function appendAiMessage(role, content, loading = false) {
    const wrap = document.getElementById("aiChatMessages");
    const message = document.createElement("div");
    message.className = `ai-msg ${role}${loading ? " loading" : ""}`;
    
    if (loading) {
        message.innerHTML = `<span style="display:flex; align-items:center; gap:8px;"><i data-lucide="loader" class="animate-spin" size="15"></i> ${content}</span>`;
    } else if (role === "assistant") {
        message.innerHTML = parseAiMarkdown(content);
    } else {
        message.textContent = content; // Tin nhắn user giữ nguyên text thường
    }
    
    wrap.appendChild(message);
    wrap.scrollTop = wrap.scrollHeight;
    refreshIcons();
    return message;
}

// 3. Hàm gửi tin nhắn cốt lõi: Tích hợp RAG (đọc kho lưu trữ) + System Prompt thân thiện
async function guiTinNhanAI() {
    const input = document.getElementById("aiChatInput");
    const text = input.value.trim();
    if (!text) return;

    input.value = "";
    const button = document.getElementById("aiChatSendBtn");
    button.disabled = true;
    
    // Hiển thị câu hỏi của User
    appendAiMessage("user", text);
    aiChatHistory.push({ role: "user", content: text });
    
    // Hiển thị trạng thái suy nghĩ tự nhiên
    const loading = appendAiMessage("assistant", "Đang suy nghĩ và lục tìm kho dữ liệu...", true);

    try {
        const { data: sessionData } = await supabaseClient.auth.getSession();
        const accessToken = sessionData?.session?.access_token;
        if (!accessToken) throw new Error("Phiên đăng nhập đã hết hạn.");

        // --- BƯỚC ĐỘT PHÁ: ĐÓNG GÓI DỮ LIỆU CỦA USER ĐỂ AI ĐỌC (RAG) ---
        // Lấy danh sách ghi chú hiện tại (tối đa 20 mục mới nhất để tránh tràn bộ nhớ)
        const dataKnowledgeBase = (cachedItems || []).slice(0, 20).map(item => ({
            tieu_de: item.file_name || getItemDisplay(item).title,
            noi_dung: item.noi_dung,
            danh_muc: item.category || "khác",
            tom_tat_ai: item.ai_summary || "chưa có tóm tắt",
            ngay_luu: item.created_at ? new Date(item.created_at).toLocaleDateString("vi-VN") : ""
        }));

        // --- THỔI HỒN TÍNH CÁCH CHO AI ---
        const systemPrompt = `Bạn là một người bạn trợ lý AI cực kỳ thông minh, cá tính, hài hước và thân thiện trên hệ thống Storage VIP.
Nhiệm vụ của bạn là trò chuyện, tâm sự và hỗ trợ người dùng giải đáp thắc mắc hoặc tra cứu dữ liệu trong kho của họ.

ĐÂY LÀ KHO DỮ LIỆU HIỆN TẠI CỦA NGƯỜI DÙNG (${currentUser.username}) ĐỂ BẠN THAM KHẢO TRẢ LỜI:
${JSON.stringify(dataKnowledgeBase)}

PHONG CÁCH NÓI CHUYỆN (BẮT BUỘC):
1. Tự nhiên như bạn bè: Hãy xưng hô lịch sự, gần gũi (ví dụ: "Mình", "Bạn", hoặc gọi tên "${currentUser.username}"). Tránh tuyệt đối các câu rập khuôn như "Tôi là mô hình AI...", "Dựa trên dữ liệu cung cấp...". Cứ trò chuyện tự nhiên như hai người bạn nhắn tin cho nhau.
2. Ngắn gọn, súc tích: Trả lời đi thẳng vào trọng tâm, không viết dài dòng gây ngộp. Nếu kho dữ liệu trống hoặc không tìm thấy thông tin họ hỏi, cứ thật thà bảo: "Hic, mình tìm nát kho lưu trữ rồi mà không thấy thông tin này nè. Bạn xem có nhớ nhầm không hoặc bấm upload thêm file lên đi!".
3. Không tự bịa quyền hạn: Bạn chỉ có quyền ĐỌC dữ liệu từ kho để trả lời, không thể tự xóa hay tự thêm ghi chú mới vào database. Nếu họ bảo bạn xóa hộ hay lưu hộ, hãy từ chối khéo: "Hic, mình chỉ là trợ lý đọc tài liệu thôi chứ không có quyền can thiệp database đâu, bạn tự bấm nút trên màn hình giúp mình với nha!".
4. Định dạng văn bản: Dùng bôi đậm (**) cho các ý chính hoặc tên file để câu trả lời gọn gàng, đẹp mắt.`;

        // Gọi Supabase Edge Function (Đoạn này giữ nguyên độ bảo mật của bạn)
        // Note: Chúng ta gửi kèm `system_prompt` và `user_context` xuống backend
        const { data, error } = await supabaseClient.functions.invoke("ai-chat", {
            body: { 
                message: text, 
                history: aiChatHistory.slice(0, -1),
                system_prompt: systemPrompt,             // Gửi tính cách xuống
                user_context: dataKnowledgeBase          // Gửi dữ liệu kho xuống
            },
            headers: { Authorization: `Bearer ${accessToken}` }
        });

        if (error) throw error;
        if (data?.error) throw new Error(data.error);

        const reply = data?.reply || "Hic, tự dưng mình bị bí từ, bạn nói lại được không?";
        loading.remove();
        appendAiMessage("assistant", reply);
        aiChatHistory.push({ role: "assistant", content: reply });
    } catch (error) {
        loading.remove();
        appendAiMessage("assistant", `⚠️ **Ối, có lỗi rồi:** ${error.message}. Bạn kiểm tra lại kết nối mạng hoặc thử lại sau nha!`);
    } finally {
        button.disabled = false;
    }
}

async function goiYDanhMucAI() {
    const content = document.getElementById("txtNoiDung").value.trim();
    if (!content) return showToast("Hãy nhập nội dung trước khi gợi ý danh mục.", "warning");

    const button = document.getElementById("btnAiSuggest");
    setButtonLoading(button, true, "AI đang suy nghĩ...");
    try {
        const { data: sessionData } = await supabaseClient.auth.getSession();
        const { data, error } = await supabaseClient.functions.invoke("ai-summarize", {
            body: { text: content, mode: "suggest_category" },
            headers: { Authorization: `Bearer ${sessionData?.session?.access_token || ""}` }
        });
        if (error) throw error;
        if (data?.error) throw new Error(data.error);

        const category = normalizeCategory(data?.category);
        document.getElementById("txtCategory").value = category;
        showToast(`💡 AI gợi ý danh mục: ${CATEGORY_CONFIG[category].label}`, "info");
    } catch (error) {
        showToast(`Lỗi gợi ý AI: ${error.message}`, "error");
    } finally {
        setButtonLoading(button, false);
    }
}

async function tomTatAI(itemId, button) {
    setButtonLoading(button, true, "");
    try {
        const { data: sessionData } = await supabaseClient.auth.getSession();
        const { data, error } = await supabaseClient.functions.invoke("ai-summarize", {
            body: { item_id: itemId },
            headers: { Authorization: `Bearer ${sessionData?.session?.access_token || ""}` }
        });
        if (error) throw error;
        if (data?.error) throw new Error(data.error);
        showToast("✨ Đã tạo tóm tắt AI thành công!", "success");
        await layDuLieu();
    } catch (error) {
        showToast(`Lỗi tóm tắt AI: ${error.message}`, "error");
    } finally {
        setButtonLoading(button, false);
    }
}