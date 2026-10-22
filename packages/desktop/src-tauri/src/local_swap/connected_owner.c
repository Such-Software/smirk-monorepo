/* Public kernel metadata only. SDK definitions own every libproc structure.
 * Inspect only the reviewed PID, never process arguments or task memory.
 * Return 1 for an accepted TCP connection owned by that exact PID lifetime,
 * 0 while no matching accepted socket is visible, and -1 for unknown/refusal.
 */
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/proc.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <stdint.h>
#include <string.h>

static int same_process(int pid, uint32_t uid, uint64_t sec, uint64_t usec) {
    struct proc_bsdinfo info;
    memset(&info, 0, sizeof(info));
    if (proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) != sizeof(info)) return 0;
    return info.pbi_pid == (uint32_t)pid && info.pbi_uid == uid && info.pbi_ruid == uid
        && info.pbi_start_tvsec == sec && info.pbi_start_tvusec == usec
        && (info.pbi_status == SRUN || info.pbi_status == SSLEEP);
}

int smirk_local_swap_connected_owner(int pid, uint32_t uid, uint64_t sec, uint64_t usec,
    int ip_version, const unsigned char *server_ip, uint16_t server_port,
    const unsigned char *client_ip, uint16_t client_port) {
    if (pid <= 0 || !server_ip || !client_ip || !server_port || !client_port
        || (ip_version != 4 && ip_version != 6) || !same_process(pid, uid, sec, usec)) return -1;
    struct proc_fdinfo fds[4096];
    int bytes = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, fds, sizeof(fds));
    if (bytes <= 0 || bytes >= (int)sizeof(fds) || bytes % (int)sizeof(fds[0]) != 0) return -1;
    for (unsigned int i = 0; i < (unsigned int)bytes / sizeof(fds[0]); ++i) {
        if (fds[i].proc_fdtype != PROX_FDTYPE_SOCKET) continue;
        struct socket_fdinfo socket;
        memset(&socket, 0, sizeof(socket));
        if (proc_pidfdinfo(pid, fds[i].proc_fd, PROC_PIDFDSOCKETINFO, &socket, sizeof(socket)) != sizeof(socket)) continue;
        if (socket.psi.soi_kind != SOCKINFO_TCP || socket.psi.soi_type != SOCK_STREAM
            || socket.psi.soi_protocol != IPPROTO_TCP
            || socket.psi.soi_proto.pri_tcp.tcpsi_state != TSI_S_ESTABLISHED) continue;
        const struct in_sockinfo *ip = &socket.psi.soi_proto.pri_tcp.tcpsi_ini;
        if ((uint16_t)ip->insi_lport != htons(server_port) || (uint16_t)ip->insi_fport != htons(client_port)) continue;
        int matches = 0;
        if (ip_version == 4 && socket.psi.soi_family == AF_INET && (ip->insi_vflag & INI_IPV4)) {
            matches = memcmp(&ip->insi_laddr.ina_46.i46a_addr4, server_ip, 4) == 0
                && memcmp(&ip->insi_faddr.ina_46.i46a_addr4, client_ip, 4) == 0;
        } else if (ip_version == 6 && socket.psi.soi_family == AF_INET6 && (ip->insi_vflag & INI_IPV6)) {
            matches = memcmp(&ip->insi_laddr.ina_6, server_ip, 16) == 0
                && memcmp(&ip->insi_faddr.ina_6, client_ip, 16) == 0;
        }
        if (matches) return same_process(pid, uid, sec, usec) ? 1 : -1;
    }
    return same_process(pid, uid, sec, usec) ? 0 : -1;
}
