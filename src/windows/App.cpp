// MFC widgets and the shared Evergreen WebView2 runtime. No bundled engine.
#include <afxwin.h>
#include <afxdlgs.h>
#include <afxcmn.h>
#include <winsock2.h>
#include <winhttp.h>
#include <shlobj.h>
#include <wrl.h>
#include <WebView2.h>
#include <filesystem>
#include <algorithm>
#include <memory>
#include <string>
#include <vector>
#include "Connection.h"
#include "resource.h"

using Microsoft::WRL::Callback;
using Microsoft::WRL::ComPtr;
namespace fs = std::filesystem;
constexpr UINT OpenButton = 1001, ReloadButton = 1002, CloseButton = 1003, TabControl = 1004;
constexpr UINT UrlCommand = 1010, ExitCommand = 1011, UiFirst = 1020, ThemeFirst = 1030;
constexpr UINT NewWindowCommand = 1040, OpenTabCommand = 1041, SelectTabFirst = 1050;
constexpr UINT FullscreenCommand = 1060;
constexpr UINT ZoomInCommand = 1070, ZoomOutCommand = 1071, ResetZoomCommand = 1072;
constexpr UINT OpenRemoteCommand = 1080;
constexpr UINT FileDropMessage = WM_APP + 1;

static UINT shortcutCommand(UINT key) {
    if (key == VK_F5) return ReloadButton;
    if (!(GetKeyState(VK_CONTROL) & 0x8000)) return 0;
    if (key >= '1' && key <= '9') return SelectTabFirst + key - '1';
    switch (key) {
    case 'N': return NewWindowCommand;
    case 'O': return GetKeyState(VK_SHIFT) & 0x8000 ? OpenRemoteCommand : OpenButton;
    case 'T': return OpenTabCommand;
    case 'W': return CloseButton;
    case 'R': return ReloadButton;
    case 'L': return UrlCommand;
    case 'Q': return ExitCommand;
    case 'F': return FullscreenCommand;
    case VK_OEM_PLUS: case VK_ADD: return ZoomInCommand;
    case VK_OEM_MINUS: case VK_SUBTRACT: return ZoomOutCommand;
    case '0': case VK_NUMPAD0: return ResetZoomCommand;
    default: return 0;
    }
}

static std::wstring environment(const wchar_t *name) {
    DWORD length = GetEnvironmentVariableW(name, nullptr, 0);
    if (!length) return {};
    std::vector<wchar_t> buffer(length);
    GetEnvironmentVariableW(name, buffer.data(), length);
    return buffer.data();
}

static std::wstring errorText(const wchar_t *message) {
    return std::wstring(message) + L" (Windows error " + std::to_wstring(GetLastError()) + L").";
}

static std::wstring fileTitle(const std::wstring &file) {
    return file == L"-" ? L"Untitled" : fs::path(file).filename().wstring();
}

struct Settings {
    std::wstring executable, root, ui;
    Settings() {
        std::wstring binary = environment(L"R2");
        if (binary.empty()) binary = L"r2.exe";
        executable = findExecutable(binary);
        if (executable.empty()) throw std::wstring(L"Cannot find radare2. Install r2 or set R2 to its executable path.");
        ui = environment(L"R2_WEBUI_UI");
        if (ui.empty()) ui = L"t";
        if (ui.find_first_not_of(L"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != std::wstring::npos)
            throw std::wstring(L"R2_WEBUI_UI must be a UI directory name.");
        root = environment(L"R2_WEBUI_ROOT");
        if (!root.empty()) {
            root = fs::absolute(root).wstring();
            if (!fs::is_regular_file(fs::path(root) / ui / L"index.html"))
                throw std::wstring(L"R2_WEBUI_ROOT must contain " + ui + L"/index.html.");
        } else {
            std::vector<wchar_t> path(32768);
            GetModuleFileNameW(nullptr, path.data(), DWORD(path.size()));
            for (fs::path base : {fs::path(path.data()).parent_path(), fs::current_path()}) {
                for (int i = 0; i < 8 && root.empty(); ++i, base = base.parent_path()) {
                    for (const auto *name : {L"webui", L"dist", L"dev", L"www"}) {
                        fs::path candidate = base / name;
                        if (fs::is_regular_file(candidate / ui / L"index.html")) {
                            root = candidate.wstring();
                            break;
                        }
                    }
                }
                if (!root.empty()) break;
            }
        }
    }
};

struct Session {
    HANDLE process = nullptr, job = nullptr;
    HINTERNET client = nullptr, connection = nullptr;
    unsigned short port = 0;
    ULONGLONG deadline = 0;
    std::wstring origin, uri, token;

    void start(const std::wstring &file, const Settings &settings) {
        SOCKET reservation = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (reservation == INVALID_SOCKET) throw std::wstring(L"Cannot create a loopback socket.");
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        int size = sizeof(address);
        // SO_EXCLUSIVEADDRUSE prevents another local listener sharing this port.
        BOOL exclusive = TRUE;
        setsockopt(reservation, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<char *>(&exclusive), sizeof(exclusive));
        if (bind(reservation, reinterpret_cast<sockaddr *>(&address), size) ||
            getsockname(reservation, reinterpret_cast<sockaddr *>(&address), &size)) {
            closesocket(reservation);
            throw std::wstring(L"Cannot reserve a loopback port.");
        }
        port = ntohs(address.sin_port);
        origin = L"http://127.0.0.1:" + std::to_wstring(port);
        uri = origin + L"/" + settings.ui + L"/";
        GUID guid;
        if (FAILED(CoCreateGuid(&guid))) { closesocket(reservation); throw std::wstring(L"Cannot create a session identifier."); }
        wchar_t guidText[40];
        StringFromGUID2(guid, guidText, 40);
        token = guidText;
        std::vector<std::wstring> args = { settings.executable, L"-N", L"-q", L"-e", L"scr.color=0", L"-e", L"http.sandbox=false",
            L"-e", L"http.bind=127.0.0.1", L"-e", L"http.port=" + std::to_wstring(port),
            L"-e", L"http.maxport=" + std::to_wstring(port), L"-e", L"http.cors=false",
            L"-e", L"http.referer=" + origin + L"/", L"-e", L"http.ui=" + settings.ui };
        if (!settings.root.empty()) {
            args.insert(args.end(), {L"-e", L"http.root=" + settings.root, L"-e", L"http.homeroot=" + settings.root});
        }
        args.insert(args.end(), {L"-c", L"k r2webui.session=" + token, L"-c", L"=h", file});
        std::wstring command;
        for (const auto &arg : args) command += quote(arg) + L" ";
        job = CreateJobObjectW(nullptr, nullptr);
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!job || !SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
            closesocket(reservation);
            throw errorText(L"Cannot create the radare2 job");
        }
        STARTUPINFOW startup{};
        startup.cb = sizeof(startup);
        PROCESS_INFORMATION child{};
        closesocket(reservation);
        if (!CreateProcessW(settings.executable.c_str(), command.data(), nullptr, nullptr, FALSE,
                            CREATE_NO_WINDOW | CREATE_SUSPENDED, nullptr, nullptr, &startup, &child))
            throw errorText(L"Cannot start radare2");
        process = child.hProcess;
        if (!AssignProcessToJobObject(job, process)) {
            TerminateProcess(process, 1);
            CloseHandle(child.hThread);
            throw errorText(L"Cannot manage the radare2 process lifetime");
        }
        DWORD resumed = ResumeThread(child.hThread);
        CloseHandle(child.hThread);
        if (resumed == DWORD(-1)) throw errorText(L"Cannot resume radare2");
        client = WinHttpOpen(L"r2webui", WINHTTP_ACCESS_TYPE_NO_PROXY, nullptr, nullptr, 0);
        if (!client) throw errorText(L"Cannot create the HTTP client");
        // Polls are bounded; no proxy and only the local server is contacted.
        WinHttpSetTimeouts(client, 100, 100, 100, 100);
        connection = WinHttpConnect(client, L"127.0.0.1", port, 0);
        if (!connection) throw errorText(L"Cannot connect to the local server");
        deadline = GetTickCount64() + 30000;
    }

    bool probe() {
        HINTERNET probe = WinHttpOpenRequest(connection, L"GET", L"/cmd/k%20r2webui.session", nullptr,
                                             (origin + L"/").c_str(), WINHTTP_DEFAULT_ACCEPT_TYPES, 0);
        if (!probe) return false;
        // Do not follow redirects to another service during readiness checks.
        DWORD disabled = WINHTTP_DISABLE_REDIRECTS;
        WinHttpSetOption(probe, WINHTTP_OPTION_DISABLE_FEATURE, &disabled, sizeof(disabled));
        bool valid = false;
        if (WinHttpSendRequest(probe, nullptr, 0, nullptr, 0, 0, 0) && WinHttpReceiveResponse(probe, nullptr)) {
            DWORD code = 0, size = sizeof(code);
            WinHttpQueryHeaders(probe, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                nullptr, &code, &size, nullptr);
            std::string body;
            char buffer[128];
            DWORD count;
            while (body.size() < 512 && WinHttpReadData(probe, buffer, sizeof(buffer), &count) && count)
                body.append(buffer, count);
            while (!body.empty() && (body.back() == '\r' || body.back() == '\n' || body.back() == ' ')) body.pop_back();
            valid = code == 200 && body == std::string(token.begin(), token.end());
        }
        WinHttpCloseHandle(probe);
        return valid;
    }

    void stop() {
        if (connection) { WinHttpCloseHandle(connection); connection = nullptr; }
        if (client) { WinHttpCloseHandle(client); client = nullptr; }
        if (job) { CloseHandle(job); job = nullptr; }
        if (process) { WaitForSingleObject(process, 2000); CloseHandle(process); process = nullptr; }
    }
    ~Session() { stop(); }
};

struct WindowState {
    HWND hwnd = nullptr;
    std::unique_ptr<Session> session;
    ServerUrl server;
    ComPtr<ICoreWebView2Controller> controller;
    ComPtr<ICoreWebView2> web;
    bool loaded = false;
    bool visible = true;
    std::wstring root, theme = L"default";
    std::wstring droppedFile;

    void stopSession() { if (session) session->stop(); }
    const std::wstring &initialUrl() const { return session ? session->uri : server.text; }
};

static void showError(HWND hwnd, const std::wstring &message) {
    MessageBoxW(hwnd, message.c_str(), L"radare2", MB_OK | MB_ICONERROR);
}

static void resizeWeb(const std::shared_ptr<WindowState> &state) {
    if (state->controller && state->hwnd) {
        RECT bounds;
        GetClientRect(state->hwnd, &bounds);
        bounds.top = 32;
        state->controller->put_Bounds(bounds);
    }
}

static void applyTheme(const std::shared_ptr<WindowState> &state) {
    if (!state->web) return;
    std::wstring css;
    if (state->theme == L"light") css = L":root{color-scheme:light;--bg:#f4f5f7!important;--pane:#fff!important;--fg:#20242b!important;--dim:#687180!important;--sel:#dce4ed!important;--bd:#c6cbd3!important}";
    if (state->theme == L"dark") css = L":root{color-scheme:dark;--bg:#0d0f12!important;--pane:#15181d!important;--fg:#c9d1d9!important;--dim:#5c6370!important;--sel:#2a2f38!important;--bd:#262a31!important}";
    std::wstring script = L"var s=document.getElementById('r2-native-theme');if(!s){s=document.createElement('style');s.id='r2-native-theme';document.head.appendChild(s)}s.textContent='" + css + L"'";
    state->web->ExecuteScript(script.c_str(), nullptr);
}

static void createWebView(const std::shared_ptr<WindowState> &state) {
    PWSTR local = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &local))) {
        showError(state->hwnd, L"Cannot locate the WebView2 data folder.");
        return;
    }
    std::wstring dataFolder = std::wstring(local) + L"\\radare2-webui\\WebView2";
    CoTaskMemFree(local);
    HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(nullptr, dataFolder.c_str(), nullptr,
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
        [state](HRESULT result, ICoreWebView2Environment *environment) -> HRESULT {
            if (!state->hwnd) return S_OK;
            if (FAILED(result) || !environment) {
                showError(state->hwnd, L"Cannot initialize WebView2. Install the Microsoft Edge WebView2 Evergreen Runtime.");
                state->stopSession();
                return S_OK;
            }
            HRESULT created = environment->CreateCoreWebView2Controller(state->hwnd,
                Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                [state](HRESULT result, ICoreWebView2Controller *controller) -> HRESULT {
                    if (!state->hwnd) { if (controller) controller->Close(); return S_OK; }
                    if (FAILED(result) || !controller) {
                        showError(state->hwnd, L"Cannot create the browser control.");
                        state->stopSession();
                        return S_OK;
                    }
                    state->controller = controller;
                    controller->put_IsVisible(state->visible);
                    if (FAILED(controller->get_CoreWebView2(&state->web))) {
                        showError(state->hwnd, L"Cannot access the browser control.");
                        state->stopSession();
                        return S_OK;
                    }
                    std::weak_ptr<WindowState> weak = state;
                    EventRegistrationToken token;
                    controller->add_AcceleratorKeyPressed(Callback<ICoreWebView2AcceleratorKeyPressedEventHandler>(
                        [weak](ICoreWebView2Controller *, ICoreWebView2AcceleratorKeyPressedEventArgs *args) -> HRESULT {
                            auto state = weak.lock();
                            if (!state || !state->hwnd || !IsWindowEnabled(state->hwnd)) return S_OK;
                            COREWEBVIEW2_KEY_EVENT_KIND kind;
                            UINT key = 0;
                            if (FAILED(args->get_KeyEventKind(&kind)) ||
                                (kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN) ||
                                FAILED(args->get_VirtualKey(&key))) return S_OK;
                            UINT command = shortcutCommand(key);
                            if (!command) return S_OK;
                            args->put_Handled(TRUE);
                            COREWEBVIEW2_PHYSICAL_KEY_STATUS status{};
                            if (SUCCEEDED(args->get_PhysicalKeyStatus(&status)) && !status.WasKeyDown)
                                PostMessageW(state->hwnd, WM_COMMAND, command, 0);
                            return S_OK;
                        }).Get(), &token);
                    state->web->AddScriptToExecuteOnDocumentCreated(LR"JS(
                        document.addEventListener('dragover', event => {
                            if ([...event.dataTransfer.types].includes('Files')) {
                                event.preventDefault(); event.stopImmediatePropagation();
                                event.dataTransfer.dropEffect = 'copy';
                            }
                        }, true);
                        document.addEventListener('drop', event => {
                            if (event.dataTransfer.files.length) {
                                event.preventDefault(); event.stopImmediatePropagation();
                                chrome.webview.postMessageWithAdditionalObjects('r2-file-drop', [...event.dataTransfer.files]);
                            }
                        }, true);
                    )JS", nullptr);
                    state->web->add_WebMessageReceived(Callback<ICoreWebView2WebMessageReceivedEventHandler>(
                        [weak](ICoreWebView2 *, ICoreWebView2WebMessageReceivedEventArgs *args) -> HRESULT {
                            auto state = weak.lock();
                            if (!state || !state->hwnd) return S_OK;
                            LPWSTR raw = nullptr;
                            if (FAILED(args->get_Source(&raw))) return S_OK;
                            std::wstring source = raw;
                            CoTaskMemFree(raw);
                            if (!state->server.matches(source)) return S_OK;
                            if (FAILED(args->TryGetWebMessageAsString(&raw))) return S_OK;
                            std::wstring message = raw;
                            CoTaskMemFree(raw);
                            if (message != L"r2-file-drop") return S_OK;
                            ComPtr<ICoreWebView2WebMessageReceivedEventArgs2> extended;
                            ComPtr<ICoreWebView2ObjectCollectionView> objects;
                            ComPtr<IUnknown> object;
                            ComPtr<ICoreWebView2File> file;
                            UINT32 count = 0;
                            if (SUCCEEDED(args->QueryInterface(IID_PPV_ARGS(&extended))) &&
                                SUCCEEDED(extended->get_AdditionalObjects(&objects)) && objects &&
                                SUCCEEDED(objects->get_Count(&count)) && count &&
                                SUCCEEDED(objects->GetValueAtIndex(0, &object)) && object &&
                                SUCCEEDED(object.As(&file)) && SUCCEEDED(file->get_Path(&raw))) {
                                state->droppedFile = raw;
                                CoTaskMemFree(raw);
                                PostMessageW(state->hwnd, FileDropMessage, 0, 0);
                            }
                            return S_OK;
                        }).Get(), &token);
                    state->web->add_NavigationCompleted(Callback<ICoreWebView2NavigationCompletedEventHandler>(
                        [weak](ICoreWebView2 *, ICoreWebView2NavigationCompletedEventArgs *) -> HRESULT {
                            if (auto state = weak.lock()) applyTheme(state);
                            return S_OK;
                        }).Get(), &token);
                    state->web->add_NavigationStarting(Callback<ICoreWebView2NavigationStartingEventHandler>(
                        [weak](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *args) -> HRESULT {
                            auto state = weak.lock();
                            if (!state) { args->put_Cancel(TRUE); return S_OK; }
                            LPWSTR raw = nullptr;
                            if (FAILED(args->get_Uri(&raw))) { args->put_Cancel(TRUE); return S_OK; }
                            std::wstring uri = raw;
                            CoTaskMemFree(raw);
                            if (uri != L"about:blank" && !state->server.matches(uri)) args->put_Cancel(TRUE);
                            return S_OK;
                        }).Get(), &token);
                    state->web->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
                        [](ICoreWebView2 *, ICoreWebView2NewWindowRequestedEventArgs *args) -> HRESULT {
                            args->put_Handled(TRUE); return S_OK;
                        }).Get(), &token);
                    resizeWeb(state);
                    if (!state->session) state->web->Navigate(state->server.text.c_str());
                    return S_OK;
                }).Get());
            if (FAILED(created)) { showError(state->hwnd, L"Cannot create WebView2."); state->stopSession(); }
            return S_OK;
        }).Get());
    if (FAILED(hr)) {
        showError(state->hwnd, L"WebView2 is unavailable. Install the Microsoft Edge WebView2 Evergreen Runtime.");
        state->stopSession();
    }
}

// A small native modal dialog, without resource files or an always-visible bar.
class UrlDialog : public CDialog {
    struct alignas(DWORD) Template {
        DLGTEMPLATE dialog{};
        WORD menu = 0, windowClass = 0, title = 0;
    } layout;
    CEdit input;
    CButton ok, cancel;
public:
    CString value;
    UrlDialog(CWnd *parent, const std::wstring &uri) : value(uri.c_str()) {
        layout.dialog.style = WS_POPUP | WS_CAPTION | WS_SYSMENU | DS_MODALFRAME;
        layout.dialog.cx = 360; layout.dialog.cy = 65;
        InitModalIndirect(&layout.dialog, parent);
    }
    BOOL OnInitDialog() override {
        CDialog::OnInitDialog();
        SetWindowText(L"Open URL on this tab’s radare2 server");
        CRect bounds; GetClientRect(&bounds);
        input.Create(WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL,
                     CRect(12, 12, bounds.right - 12, 38), this, 2001);
        input.SetWindowText(value);
        ok.Create(L"Open", WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_DEFPUSHBUTTON,
                  CRect(bounds.right - 184, 50, bounds.right - 104, 78), this, IDOK);
        cancel.Create(L"Cancel", WS_CHILD | WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
                      CRect(bounds.right - 92, 50, bounds.right - 12, 78), this, IDCANCEL);
        input.SetFocus(); input.SetSel(0, -1);
        return FALSE;
    }
    void OnOK() override { input.GetWindowText(value); CDialog::OnOK(); }
};

class RemoteDialog : public CDialog {
    CComboBox choices;
    CEdit input;
    AgentSessionQuery query;
    std::vector<AgentSession> sessions;
public:
    std::optional<ServerUrl> url;
    bool fromAgent = false;

    explicit RemoteDialog(CWnd *parent) : CDialog(IDD_REMOTE_SERVER, parent) {}

    BOOL OnInitDialog() override {
        CDialog::OnInitDialog();
        choices.SubclassDlgItem(IDC_SERVER_CHOICE, this);
        input.SubclassDlgItem(IDC_SERVER_URL, this);
        choices.AddString(L"Custom URL");
        choices.SetCurSel(0);
        input.SendMessage(EM_SETCUEBANNER, TRUE, reinterpret_cast<LPARAM>(L"http://server:9090/"));
        input.SetFocus();
        if (query.start()) SetTimer(1, 100, nullptr);
        return FALSE;
    }

    afx_msg void OnTimer(UINT_PTR) {
        if (!query.poll(sessions)) return;
        KillTimer(1);
        for (const auto &session : sessions) {
            if (choices.AddString(session.label.c_str()) < 0) break;
        }
    }

    afx_msg void OnChoiceChanged() {
        bool custom = choices.GetCurSel() == 0;
        input.EnableWindow(custom);
        if (custom) input.SetFocus();
    }

    void OnOK() override {
        int index = choices.GetCurSel();
        fromAgent = index > 0 && index <= int(sessions.size());
        if (fromAgent) {
            url = sessions[index - 1].url;
        } else {
            CString address;
            input.GetWindowText(address);
            url = ServerUrl::parse(address.GetString());
        }
        if (!url) {
            showError(m_hWnd, L"Enter a complete URL beginning with http:// or https://.");
            input.SetFocus();
            return;
        }
        CDialog::OnOK();
    }

    DECLARE_MESSAGE_MAP()
};
BEGIN_MESSAGE_MAP(RemoteDialog, CDialog)
    ON_CBN_SELCHANGE(IDC_SERVER_CHOICE, &RemoteDialog::OnChoiceChanged)
    ON_WM_TIMER()
END_MESSAGE_MAP()

class BrowserWindow : public CFrameWnd {
    struct Tab {
        std::shared_ptr<WindowState> state = std::make_shared<WindowState>();
        std::wstring title;
    };
    std::vector<Tab> pages;
    CTabCtrl tabs;
    CMenu menu;
    HMENU windowMenu = nullptr;
    bool fullscreen = false;
    WINDOWPLACEMENT normalPlacement{sizeof(WINDOWPLACEMENT)};
    LONG_PTR normalStyle = 0;
    std::wstring droppedFile;
    static std::vector<BrowserWindow *> frames;
    DECLARE_MESSAGE_MAP()

    void updateWindowMenu() {
        auto *popup = CMenu::FromHandle(windowMenu);
        int count = popup->GetMenuItemCount();
        while (count > int(pages.size())) popup->DeleteMenu(--count, MF_BYPOSITION);
        for (int i = count; i < int(pages.size()); ++i) {
            std::wstring number = std::to_wstring(i + 1);
            std::wstring label = L"Select Tab " + number;
            if (i < 9) label += L"\tCtrl+" + number;
            popup->AppendMenu(MF_STRING, SelectTabFirst, label.c_str());
        }
    }

    void activate(int index) {
        tabs.SetCurSel(index);
        for (int i = 0; i < int(pages.size()); ++i) {
            auto &state = pages[i].state;
            state->visible = i == index;
            if (state->controller) state->controller->put_IsVisible(state->visible);
        }
        if (index >= 0 && index < int(pages.size())) {
            auto &page = pages[index];
            SetWindowText((page.title + L" — radare2").c_str());
            if (page.state->controller)
                page.state->controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
        }
    }
    void addTab(Tab page) {
        page.state->hwnd = m_hWnd;
        int index = int(pages.size());
        tabs.InsertItem(index, page.title.c_str());
        pages.push_back(std::move(page));
        updateWindowMenu();
        activate(index);
        createWebView(pages[index].state);
    }
    void addFile(const std::wstring &file) {
        try {
            Settings settings;
            Tab page;
            page.title = fileTitle(file);
            page.state->root = settings.root;
            auto &session = page.state->session;
            session = std::make_unique<Session>();
            session->start(file, settings);
            page.state->server = ServerUrl::parse(session->origin + L"/").value();
            addTab(std::move(page));
        } catch (const std::wstring &message) { showError(m_hWnd, message); }
          catch (const std::exception &) { showError(m_hWnd, L"Cannot open the file or locate the web UI."); }
    }
    void closeTab(int index) {
        if (index < 0 || index >= int(pages.size())) return;
        auto state = pages[index].state;
        state->hwnd = nullptr;
        if (state->controller) state->controller->Close();
        state->web.Reset(); state->controller.Reset();
        state->stopSession();
        pages.erase(pages.begin() + index);
        tabs.DeleteItem(index);
        updateWindowMenu();
        if (pages.empty()) DestroyWindow();
        else activate((std::min)(index, int(pages.size()) - 1));
    }
public:
    static bool hasWindows() { return !frames.empty(); }
    static BrowserWindow *fromWindow(HWND hwnd) {
        HWND root = GetAncestor(hwnd, GA_ROOT);
        for (auto *frame : frames) if (frame->GetSafeHwnd() == root) return frame;
        return nullptr;
    }
    bool start() {
        if (!Create(nullptr, L"radare2", WS_OVERLAPPEDWINDOW, CRect(80, 80, 1280, 880))) return false;
        frames.push_back(this);
        HICON icon = AfxGetApp()->LoadIcon(IDI_R2WEBUI);
        SetIcon(icon, TRUE);
        SetIcon(icon, FALSE);
        CMenu fileMenu, viewMenu, uiMenu, themeMenu, windowPopup;
        menu.CreateMenu(); fileMenu.CreatePopupMenu(); viewMenu.CreatePopupMenu(); uiMenu.CreatePopupMenu(); themeMenu.CreatePopupMenu(); windowPopup.CreatePopupMenu();
        fileMenu.AppendMenu(MF_STRING, NewWindowCommand, L"&New Window\tCtrl+N");
        fileMenu.AppendMenu(MF_STRING, OpenButton, L"&Open…\tCtrl+O");
        fileMenu.AppendMenu(MF_STRING, OpenTabCommand, L"Open in New &Tab…\tCtrl+T");
        fileMenu.AppendMenu(MF_STRING, OpenRemoteCommand, L"Open &Remote Server…\tCtrl+Shift+O");
        fileMenu.AppendMenu(MF_STRING, CloseButton, L"&Close Tab\tCtrl+W");
        fileMenu.AppendMenu(MF_SEPARATOR);
        fileMenu.AppendMenu(MF_STRING, ExitCommand, L"E&xit\tCtrl+Q");
        viewMenu.AppendMenu(MF_STRING, ReloadButton, L"&Reload\tF5");
        viewMenu.AppendMenu(MF_STRING, UrlCommand, L"Open &URL…\tCtrl+L");
        viewMenu.AppendMenu(MF_STRING, FullscreenCommand, L"Toggle &Full Screen\tCtrl+F");
        viewMenu.AppendMenu(MF_STRING, ZoomInCommand, L"Zoom &In\tCtrl++");
        viewMenu.AppendMenu(MF_STRING, ZoomOutCommand, L"Zoom &Out\tCtrl+-");
        viewMenu.AppendMenu(MF_STRING, ResetZoomCommand, L"&Actual Size\tCtrl+0");
        const wchar_t *uis[] = {L"Tiles", L"Material", L"Panels", L"Enyo"};
        for (UINT i = 0; i < 4; ++i) uiMenu.AppendMenu(MF_STRING, UiFirst + i, uis[i]);
        const wchar_t *themes[] = {L"Web UI Default", L"Light", L"Dark"};
        for (UINT i = 0; i < 3; ++i) themeMenu.AppendMenu(MF_STRING, ThemeFirst + i, themes[i]);
        viewMenu.AppendMenu(MF_POPUP, UINT_PTR(uiMenu.Detach()), L"Web UI");
        viewMenu.AppendMenu(MF_POPUP, UINT_PTR(themeMenu.Detach()), L"Theme");
        menu.AppendMenu(MF_POPUP, UINT_PTR(fileMenu.Detach()), L"&File");
        menu.AppendMenu(MF_POPUP, UINT_PTR(viewMenu.Detach()), L"&View");
        windowMenu = windowPopup.Detach();
        MENUINFO info{sizeof(info)};
        info.fMask = MIM_STYLE;
        info.dwStyle = MNS_NOTIFYBYPOS;
        SetMenuInfo(windowMenu, &info);
        menu.AppendMenu(MF_POPUP, UINT_PTR(windowMenu), L"&Window");
        SetMenu(&menu);
        DragAcceptFiles(TRUE);
        tabs.Create(WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | TCS_SINGLELINE, CRect(0, 0, 1200, 32), this, TabControl);
        SetTimer(1, 150, nullptr);
        return true;
    }
    static HWND openFile(const std::wstring &file, HWND tabParent = nullptr) {
        if (auto *frame = fromWindow(tabParent)) { frame->addFile(file); return frame->m_hWnd; }
        auto *frame = new BrowserWindow();
        if (!frame->start()) return nullptr;
        frame->addFile(file);
        frame->ShowWindow(SW_SHOW);
        return frame->m_hWnd;
    }
    static void openServer(ServerUrl url, HWND tabParent, bool fromAgent) {
        if (fromAgent) {
            for (auto *frame : frames) {
                for (const auto &page : frame->pages) {
                    const auto &state = page.state;
                    if (state->session && state->server.sameServer(url)) {
                        url.text = state->initialUrl();
                        break;
                    }
                }
            }
        }
        auto *frame = fromWindow(tabParent);
        if (!frame) {
            frame = new BrowserWindow();
            if (!frame->start()) return;
        }
        Tab page;
        page.title = url.label();
        page.state->server = std::move(url);
        frame->addTab(std::move(page));
        frame->ShowWindow(SW_SHOW);
    }
    static void choose(HWND parent, const std::wstring &initialFile = {}, bool openInTab = true) {
        CFileDialog dialog(TRUE, nullptr, nullptr, OFN_FILEMUSTEXIST | OFN_EXPLORER | OFN_NOCHANGEDIR | OFN_ALLOWMULTISELECT,
                           L"All files (*.*)|*.*||", CWnd::FromHandle(parent));
        std::vector<wchar_t> paths(65536);
        initialFile.copy(paths.data(), (std::min)(initialFile.size(), paths.size() - 1));
        dialog.m_ofn.lpstrFile = paths.data();
        dialog.m_ofn.nMaxFile = DWORD(paths.size());
        if (dialog.DoModal() == IDOK) {
            HWND target = openInTab ? parent : nullptr;
            POSITION position = dialog.GetStartPosition();
            while (position) {
                HWND opened = openFile(dialog.GetNextPathName(position).GetString(), target);
                if (openInTab && opened) target = opened;
            }
        }
    }
    static bool handleMessage(MSG *message) {
        auto *current = fromWindow(message->hwnd);
        if (!current || !IsWindowEnabled(current->m_hWnd) || message->message != WM_KEYDOWN) return false;
        UINT command = shortcutCommand(UINT(message->wParam));
        if (!command) return false;
        if (!(message->lParam & (1L << 30))) current->PostMessage(WM_COMMAND, command);
        return true;
    }
    afx_msg void OnNewWindow() { openFile(L"-"); }
    afx_msg void OnOpen() { choose(m_hWnd, {}, false); }
    afx_msg void OnOpenTab() { choose(m_hWnd); }
    afx_msg void OnOpenRemote() {
        HWND parent = m_hWnd;
        RemoteDialog dialog(this);
        if (dialog.DoModal() == IDOK && dialog.url)
            openServer(std::move(*dialog.url), parent, dialog.fromAgent);
    }
    afx_msg void OnSelectTab(UINT id) {
        int index = int(id - SelectTabFirst);
        if (index >= 0 && index < int(pages.size())) activate(index);
    }
    afx_msg LRESULT OnWindowMenu(WPARAM position, LPARAM popup) {
        if (reinterpret_cast<HMENU>(popup) == windowMenu && position < pages.size())
            activate(int(position));
        return 0;
    }
    afx_msg void OnDropFiles(HDROP drop) {
        UINT size = DragQueryFileW(drop, 0, nullptr, 0);
        if (size) {
            std::vector<wchar_t> path(size + 1);
            DragQueryFileW(drop, 0, path.data(), UINT(path.size()));
            droppedFile = path.data();
            PostMessage(FileDropMessage);
        }
        DragFinish(drop);
    }
    afx_msg LRESULT OnFileDrop(WPARAM, LPARAM) {
        std::wstring path = std::move(droppedFile);
        droppedFile.clear();
        for (auto &page : pages) {
            if (path.empty()) path = std::move(page.state->droppedFile);
            page.state->droppedFile.clear();
        }
        if (!path.empty() && IsWindowEnabled(m_hWnd)) choose(m_hWnd, path);
        return 0;
    }
    afx_msg void OnCloseTab() { closeTab(tabs.GetCurSel()); }
    afx_msg void OnFullscreen() {
        if (!fullscreen) {
            MONITORINFO monitor{sizeof(MONITORINFO)};
            if (!GetWindowPlacement(&normalPlacement) ||
                !GetMonitorInfoW(MonitorFromWindow(m_hWnd, MONITOR_DEFAULTTONEAREST), &monitor)) return;
            normalStyle = GetWindowLongPtrW(m_hWnd, GWL_STYLE);
            SetWindowLongPtrW(m_hWnd, GWL_STYLE, normalStyle & ~LONG_PTR(WS_OVERLAPPEDWINDOW));
            fullscreen = true;
            const RECT &bounds = monitor.rcMonitor;
            SetWindowPos(&wndTop, bounds.left, bounds.top, bounds.right - bounds.left,
                         bounds.bottom - bounds.top, SWP_FRAMECHANGED | SWP_NOOWNERZORDER);
        } else {
            fullscreen = false;
            SetWindowLongPtrW(m_hWnd, GWL_STYLE, normalStyle);
            SetWindowPlacement(&normalPlacement);
            SetWindowPos(nullptr, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER |
                         SWP_NOOWNERZORDER | SWP_FRAMECHANGED);
        }
    }
    afx_msg void OnExit() {
        for (auto *frame : std::vector<BrowserWindow *>(frames)) frame->DestroyWindow();
    }
    afx_msg void OnURL() {
        int index = tabs.GetCurSel();
        if (index < 0) return;
        auto state = pages[index].state;
        LPWSTR raw = nullptr;
        std::wstring uri = state->initialUrl();
        if (state->web && SUCCEEDED(state->web->get_Source(&raw))) { uri = raw; CoTaskMemFree(raw); }
        UrlDialog dialog(this, uri);
        if (dialog.DoModal() == IDOK) {
            auto url = ServerUrl::parse(dialog.value.GetString());
            if (state->web && url && state->server.sameServer(*url)) state->web->Navigate(url->text.c_str());
        }
    }
    afx_msg void OnUI(UINT id) {
        int index = tabs.GetCurSel();
        if (index < 0) return;
        auto state = pages[index].state;
        const wchar_t *uis[] = {L"t", L"m", L"p", L"enyo"};
        std::wstring ui = uis[id - UiFirst];
        std::error_code error;
        if (!state->root.empty() && !fs::is_regular_file(fs::path(state->root) / ui / L"index.html", error)) {
            showError(m_hWnd, L"Build this web UI and rebuild the app, or set R2_WEBUI_ROOT to a directory containing it.");
            return;
        }
        if (state->web) state->web->Navigate(state->server.path(L"/" + ui + L"/").c_str());
    }
    afx_msg void OnTheme(UINT id) {
        int index = tabs.GetCurSel();
        if (index < 0) return;
        const wchar_t *themes[] = {L"default", L"light", L"dark"};
        pages[index].state->theme = themes[id - ThemeFirst];
        applyTheme(pages[index].state);
    }
    afx_msg void OnReload() {
        int index = tabs.GetCurSel();
        if (index >= 0 && pages[index].state->web) pages[index].state->web->Reload();
    }
    afx_msg void OnZoom(UINT id) {
        int index = tabs.GetCurSel();
        if (index < 0 || !pages[index].state->controller) return;
        auto controller = pages[index].state->controller;
        double zoom = 1.0;
        if (FAILED(controller->get_ZoomFactor(&zoom))) return;
        if (id == ZoomInCommand) zoom *= 1.1;
        else if (id == ZoomOutCommand) zoom /= 1.1;
        else zoom = 1.0;
        controller->put_ZoomFactor(std::clamp(zoom, 0.25, 5.0));
    }
    afx_msg void OnTabChanged(NMHDR *, LRESULT *result) { activate(tabs.GetCurSel()); *result = 0; }
    afx_msg void OnSize(UINT type, int width, int height) {
        CFrameWnd::OnSize(type, width, height);
        if (tabs.GetSafeHwnd()) tabs.MoveWindow(0, 0, width, 32);
        for (auto &page : pages) resizeWeb(page.state);
    }
    afx_msg void OnTimer(UINT_PTR) {
        for (auto &page : pages) {
            auto state = page.state;
            if (!state->session) continue;
            auto &session = *state->session;
            if (!session.process) continue;
            if (WaitForSingleObject(session.process, 0) == WAIT_OBJECT_0) {
                DWORD code = 0;
                GetExitCodeProcess(session.process, &code);
                session.stop();
                showError(m_hWnd, page.title + L": radare2 exited (status " + std::to_wstring(code) + L").");
            } else if (!state->loaded) {
                if (GetTickCount64() > session.deadline) {
                    session.stop();
                    showError(m_hWnd, L"Timed out waiting for radare2 or WebView2.");
                } else if (state->web && session.probe()) {
                    state->loaded = true;
                    state->web->Navigate(session.uri.c_str());
                }
            }
        }
    }
    afx_msg void OnDestroy() {
        KillTimer(1);
        for (auto &page : pages) {
            auto state = page.state;
            state->hwnd = nullptr;
            if (state->controller) state->controller->Close();
            state->web.Reset(); state->controller.Reset();
            state->stopSession();
        }
        frames.erase(std::remove(frames.begin(), frames.end(), this), frames.end());
        if (AfxGetApp()->m_pMainWnd == this) AfxGetApp()->m_pMainWnd = nullptr;
        CFrameWnd::OnDestroy();
        if (frames.empty()) PostQuitMessage(0);
    }
    void PostNcDestroy() override { delete this; }
};
std::vector<BrowserWindow *> BrowserWindow::frames;
BEGIN_MESSAGE_MAP(BrowserWindow, CFrameWnd)
    ON_COMMAND(OpenButton, &BrowserWindow::OnOpen)
    ON_COMMAND(NewWindowCommand, &BrowserWindow::OnNewWindow)
    ON_COMMAND(OpenTabCommand, &BrowserWindow::OnOpenTab)
    ON_COMMAND(OpenRemoteCommand, &BrowserWindow::OnOpenRemote)
    ON_COMMAND_RANGE(SelectTabFirst, SelectTabFirst + 8, &BrowserWindow::OnSelectTab)
    ON_MESSAGE(WM_MENUCOMMAND, &BrowserWindow::OnWindowMenu)
    ON_COMMAND(ReloadButton, &BrowserWindow::OnReload)
    ON_COMMAND(CloseButton, &BrowserWindow::OnCloseTab)
    ON_COMMAND(UrlCommand, &BrowserWindow::OnURL)
    ON_COMMAND(ExitCommand, &BrowserWindow::OnExit)
    ON_COMMAND(FullscreenCommand, &BrowserWindow::OnFullscreen)
    ON_COMMAND_RANGE(ZoomInCommand, ResetZoomCommand, &BrowserWindow::OnZoom)
    ON_COMMAND_RANGE(UiFirst, UiFirst + 3, &BrowserWindow::OnUI)
    ON_COMMAND_RANGE(ThemeFirst, ThemeFirst + 2, &BrowserWindow::OnTheme)
    ON_NOTIFY(TCN_SELCHANGE, TabControl, &BrowserWindow::OnTabChanged)
    ON_WM_DROPFILES()
    ON_MESSAGE(FileDropMessage, &BrowserWindow::OnFileDrop)
    ON_WM_SIZE()
    ON_WM_TIMER()
    ON_WM_DESTROY()
END_MESSAGE_MAP()

class App : public CWinApp {
    bool sockets = false;
public:
    BOOL InitInstance() override {
        CWinApp::InitInstance();
        if (!AfxOleInit()) return FALSE;
        WSADATA data;
        if (WSAStartup(MAKEWORD(2, 2), &data)) return FALSE;
        sockets = true;
        INITCOMMONCONTROLSEX controls{sizeof(controls), ICC_TAB_CLASSES};
        InitCommonControlsEx(&controls);
        SetProcessDPIAware();
        int argc = 0;
        LPWSTR *args = CommandLineToArgvW(GetCommandLineW(), &argc);
        if (!args) return FALSE;
        if (argc < 2) BrowserWindow::openFile(L"-");
        HWND target = nullptr;
        for (int i = 1; i < argc; ++i) {
            try { target = BrowserWindow::openFile(fs::absolute(args[i]).wstring(), target); }
            catch (const std::exception &) { showError(nullptr, L"Invalid file path."); }
        }
        LocalFree(args);
        // Each top-level frame owns itself; the last frame posts WM_QUIT.
        m_pMainWnd = nullptr;
        return BrowserWindow::hasWindows();
    }
    BOOL PreTranslateMessage(MSG *message) override {
        if (BrowserWindow::handleMessage(message)) return TRUE;
        return CWinApp::PreTranslateMessage(message);
    }
    int ExitInstance() override {
        if (sockets) WSACleanup();
        return CWinApp::ExitInstance();
    }
} app;
