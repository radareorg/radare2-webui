#include "Connection.h"

#include <roapi.h>
#include <shlwapi.h>
#include <urlmon.h>
#include <windows.data.json.h>
#include <wrl/client.h>
#include <wrl/wrappers/corewrappers.h>
#include <algorithm>
#include <filesystem>
#include <memory>
#include <type_traits>

using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Wrappers::HString;
using Microsoft::WRL::Wrappers::HStringReference;

std::wstring findExecutable(const std::wstring &binary) {
    std::vector<wchar_t> path(32768);
    DWORD length = SearchPathW(nullptr, binary.c_str(), L".exe", DWORD(path.size()), path.data(), nullptr);
    return length && length < path.size() ? std::wstring(path.data(), length) : std::wstring();
}

// CommandLineToArgvW quoting, including embedded quotes and trailing slashes.
std::wstring quote(const std::wstring &value) {
    std::wstring result = L"\"";
    size_t slashes = 0;
    for (wchar_t c : value) {
        if (c == L'\\') { ++slashes; continue; }
        result.append(slashes * (c == L'\"' ? 2 : 1), L'\\');
        if (c == L'\"') result += L'\\';
        result += c;
        slashes = 0;
    }
    result.append(slashes * 2, L'\\');
    return result + L'\"';
}

static std::wstring trim(const std::wstring &text) {
    const wchar_t *space = L" \t\r\n";
    size_t start = text.find_first_not_of(space);
    return start == std::wstring::npos ? std::wstring()
        : text.substr(start, text.find_last_not_of(space) - start + 1);
}

static ComPtr<IUri> parseUri(const std::wstring &address) {
    ComPtr<IUri> uri;
    if (address.find(L'\0') != std::wstring::npos ||
        (_wcsnicmp(address.c_str(), L"http://", 7) && _wcsnicmp(address.c_str(), L"https://", 8)))
        return uri;
    if (FAILED(CreateUri(address.c_str(), Uri_CREATE_CANONICALIZE | Uri_CREATE_NO_IE_SETTINGS |
                         Uri_CREATE_NO_PRE_PROCESS_HTML_URI, 0, &uri))) uri.Reset();
    return uri;
}

static std::wstring uriString(IUri *uri, Uri_PROPERTY property) {
    BSTR raw = nullptr;
    if (FAILED(uri->GetPropertyBSTR(property, &raw, 0)) || !raw) return {};
    std::wstring text(raw, SysStringLen(raw));
    SysFreeString(raw);
    return text;
}

static DWORD defaultPort(const std::wstring &scheme) { return scheme == L"https" ? 443 : 80; }

static std::optional<ServerUrl> serverUrl(IUri *uri) {
    ServerUrl url;
    url.scheme = uriString(uri, Uri_PROPERTY_SCHEME_NAME);
    url.host = uriString(uri, Uri_PROPERTY_HOST);
    if (url.host.empty() || (url.scheme != L"http" && url.scheme != L"https")) return {};
    if (url.host.front() != L'[' && url.host.find(L':') != std::wstring::npos)
        url.host = L"[" + url.host + L"]";
    HRESULT port = uri->GetPort(&url.port);
    if (FAILED(port) || (port == S_OK && (url.port == 0 || url.port > 65535))) return {};
    if (port == S_FALSE) url.port = defaultPort(url.scheme);
    url.text = uriString(uri, Uri_PROPERTY_ABSOLUTE_URI);
    if (url.text.empty()) return {};
    return url;
}

std::optional<ServerUrl> ServerUrl::parse(const std::wstring &address) {
    auto uri = parseUri(trim(address));
    return uri ? serverUrl(uri.Get()) : std::nullopt;
}

bool ServerUrl::matches(const std::wstring &address) const {
    auto url = parse(address);
    return url && sameServer(*url);
}

bool ServerUrl::sameServer(const ServerUrl &other) const {
    return scheme == other.scheme && port == other.port && _wcsicmp(host.c_str(), other.host.c_str()) == 0;
}

std::wstring ServerUrl::label() const {
    return port == defaultPort(scheme) ? host : host + L":" + std::to_wstring(port);
}

std::wstring ServerUrl::path(const std::wstring &path) const {
    return scheme + L"://" + label() + path;
}

static std::optional<ServerUrl> agentUrl(std::wstring address) {
    address = trim(address);
    if (_wcsnicmp(address.c_str(), L"r2web://", 8) == 0) address.replace(0, 5, L"http");
    auto uri = parseUri(address);
    if (!uri) return {};
    std::wstring host = uriString(uri.Get(), Uri_PROPERTY_HOST);
    const wchar_t *loopback = nullptr;
    if (host == L"0.0.0.0") loopback = L"127.0.0.1";
    if (host == L"::" || host == L"[::]") loopback = L"[::1]";
    std::wstring path = uriString(uri.Get(), Uri_PROPERTY_PATH);
    if (path.size() >= 5 && path.compare(path.size() - 5, 5, L"/cmd/") == 0) path.resize(path.size() - 4);
    else if (path.size() >= 4 && path.compare(path.size() - 4, 4, L"/cmd") == 0) path.resize(path.size() - 3);
    if (path.empty()) path = L"/";
    ComPtr<IUriBuilder> builder;
    ComPtr<IUri> result;
    if (FAILED(CreateIUriBuilder(uri.Get(), 0, 0, &builder)) ||
        (loopback && FAILED(builder->SetHost(loopback))) || FAILED(builder->SetPath(path.c_str())) ||
        FAILED(builder->CreateUriSimple(0, 0, &result))) return {};
    return serverUrl(result.Get());
}

namespace Json = ABI::Windows::Data::Json;

static std::wstring stringField(Json::IJsonObject *record, const wchar_t *field) {
    HString value;
    if (FAILED(record->GetNamedString(HStringReference(field).Get(), value.GetAddressOf()))) return {};
    UINT32 length = 0;
    const wchar_t *text = value.GetRawBuffer(&length);
    return std::wstring(text, length);
}

static std::vector<AgentSession> parseSessions(const std::string &bytes) {
    std::vector<AgentSession> sessions;
    int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes.data(), int(bytes.size()), nullptr, 0);
    if (!size) return sessions;
    std::wstring text(size, L'\0');
    if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes.data(), int(bytes.size()), text.data(), size))
        return sessions;
    Microsoft::WRL::Wrappers::RoInitializeWrapper runtime(RO_INIT_SINGLETHREADED);
    if (FAILED(runtime)) return sessions;
    ComPtr<Json::IJsonValueStatics> parser;
    ComPtr<Json::IJsonValue> root;
    ComPtr<Json::IJsonArray> array;
    ComPtr<ABI::Windows::Foundation::Collections::IVector<Json::IJsonValue *>> records;
    UINT32 count = 0;
    if (FAILED(RoGetActivationFactory(HStringReference(RuntimeClass_Windows_Data_Json_JsonValue).Get(),
                                     IID_PPV_ARGS(&parser))) ||
        FAILED(parser->Parse(HStringReference(text.c_str(), UINT32(text.size())).Get(), &root)) ||
        FAILED(root->GetArray(&array)) || FAILED(array.As(&records)) || FAILED(records->get_Size(&count)))
        return sessions;
    for (UINT32 i = 0; i < count; ++i) {
        ComPtr<Json::IJsonObject> record;
        if (FAILED(array->GetObjectAt(i, &record))) continue;
        auto url = agentUrl(stringField(record.Get(), L"uri"));
        if (!url) continue;
        std::wstring label = url->label();
        std::wstring file = stringField(record.Get(), L"file");
        if (file.find(L"://") == std::wstring::npos) file = std::filesystem::path(file).filename().wstring();
        if (!file.empty()) label += L" — " + file;
        sessions.push_back({std::move(label), std::move(*url)});
    }
    std::sort(sessions.begin(), sessions.end(), [](const AgentSession &a, const AgentSession &b) {
        return StrCmpLogicalW(a.label.c_str(), b.label.c_str()) < 0;
    });
    return sessions;
}

struct CloseWinHandle {
    void operator()(HANDLE handle) const { CloseHandle(handle); }
};
using UniqueHandle = std::unique_ptr<void, CloseWinHandle>;

bool AgentSessionQuery::start() {
    std::wstring executable = findExecutable(L"r2agent.exe");
    if (executable.empty()) return false;
    SECURITY_ATTRIBUTES inherit{sizeof(inherit), nullptr, TRUE};
    HANDLE read, write;
    if (!CreatePipe(&read, &write, &inherit, 0)) return false;
    UniqueHandle reader(read), writer(write);
    HANDLE device = CreateFileW(L"NUL", GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
                                &inherit, OPEN_EXISTING, 0, nullptr);
    if (device == INVALID_HANDLE_VALUE) return false;
    UniqueHandle nullDevice(device);
    HANDLE inherited[] = {write, device};
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    std::vector<BYTE> buffer(size);
    auto attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(buffer.data());
    if (!InitializeProcThreadAttributeList(attributes, 1, 0, &size)) return false;
    std::unique_ptr<std::remove_pointer_t<LPPROC_THREAD_ATTRIBUTE_LIST>, decltype(&DeleteProcThreadAttributeList)>
        attributeList(attributes, DeleteProcThreadAttributeList);
    if (!UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                                   inherited, sizeof(inherited), nullptr, nullptr)) return false;
    UniqueHandle childJob(CreateJobObjectW(nullptr, nullptr));
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (!childJob || !SetInformationJobObject(childJob.get(), JobObjectExtendedLimitInformation, &limits, sizeof(limits)))
        return false;

    STARTUPINFOEXW startup{};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = startup.StartupInfo.hStdError = device;
    startup.StartupInfo.hStdOutput = write;
    startup.lpAttributeList = attributes;
    PROCESS_INFORMATION child{};
    std::wstring command = quote(executable) + L" -Lj";
    if (!CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, TRUE,
                        EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW | CREATE_SUSPENDED,
                        nullptr, nullptr, &startup.StartupInfo, &child)) return false;
    UniqueHandle childProcess(child.hProcess), thread(child.hThread);
    if (!AssignProcessToJobObject(childJob.get(), childProcess.get())) {
        TerminateProcess(childProcess.get(), 1);
        return false;
    }
    if (ResumeThread(thread.get()) == DWORD(-1)) return false;
    job = childJob.release();
    process = childProcess.release();
    output = reader.release();
    deadline = GetTickCount64() + 5000;
    return true;
}

bool AgentSessionQuery::poll(std::vector<AgentSession> &sessions) {
    if (!process) return true;
    DWORD state = WaitForSingleObject(process, 0);
    char buffer[4096];
    DWORD available;
    while (PeekNamedPipe(output, nullptr, 0, nullptr, &available, nullptr) && available) {
        DWORD count;
        if (!ReadFile(output, buffer, (std::min)(available, DWORD(sizeof(buffer))), &count, nullptr) || !count) break;
        data.append(buffer, count);
        if (data.size() > 1024 * 1024) { stop(); return true; }
    }
    if (state == WAIT_TIMEOUT && GetTickCount64() < deadline) return false;
    DWORD code;
    if (state == WAIT_OBJECT_0 && GetExitCodeProcess(process, &code) && code == 0)
        sessions = parseSessions(data);
    stop();
    return true;
}

void AgentSessionQuery::stop() {
    if (job) { CloseHandle(job); job = nullptr; }
    if (process) { CloseHandle(process); process = nullptr; }
    if (output) { CloseHandle(output); output = nullptr; }
}
