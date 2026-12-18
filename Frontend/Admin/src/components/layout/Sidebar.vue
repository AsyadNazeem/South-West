<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  hasAllPermissions,
  hasPermission,
  logout as logoutSession
} from '@/auth/authorization'

import {
  LayoutDashboard,
  Users,
  Package,
  Warehouse,
  ShoppingCart,
  Banknote,
  CreditCard,
  BarChart3,
  Megaphone,
  LayoutTemplate,
  Settings,
  ChevronRight,
  LogOut,
  X
} from 'lucide-vue-next'

defineProps({
  collapsed: {
    type: Boolean,
    default: false
  },

  mobileOpen: {
    type: Boolean,
    default: false
  }
})

const route = useRoute()
const router = useRouter()

const menuDefinitions = [
  {
    key: 'customers',
    label: 'Customers',
    icon: Users,
    children: [
      { label: 'All Customers', to: '/admin/customers/all-customers', permissions: ['customers.view'] },
      { label: 'Addresses', to: '/admin/customers/addresses', permissions: ['customers.view'] },
      { label: 'Reviews', to: '/admin/customers/reviews', permissions: ['product_reviews.view'] }
    ]
  },
  {
    key: 'products',
    label: 'Products',
    icon: Package,
    children: [
      { label: 'Categories', to: '/admin/products/categories', permissions: ['products.view'] },
      { label: 'Brands', to: '/admin/products/brands', permissions: ['products.view'] },
      { label: 'Units', to: '/admin/products/units', permissions: ['products.view'] },
      { label: 'Warranty', to: '/admin/products/warranty', permissions: ['products.view'] },
      { label: 'Item Type', to: '/admin/products/item-types', permissions: ['products.view'] },
      { label: 'Specifications', to: '/admin/products/item-specifications', permissions: ['products.view'] },
      { label: 'Items', to: '/admin/products/items', permissions: ['products.view'] },
      { label: "Item Variants", to: "/admin/products/item-variants", permissions: ['products.view']},
      { label: 'Item Prices', to: '/admin/products/item-prices', permissions: ['products.view'] },
      { label: 'Images', to: '/admin/products/item-images', permissions: ['item_images.view'] },
      { label: 'Bulk Product Import', to: '/admin/products/bulk-import', permissions: ['products.create'] }
    ]
  },
  {
    key: 'inventory',
    label: 'Inventory',
    icon: Warehouse,
    children: [
      { label: 'Locations', to: '/admin/inventory/locations', permissions: ['inventory.view'] },
      { label: 'Stock', to: '/admin/inventory/stock', permissions: ['inventory.view'] },
      { label: 'Stock Movements', to: '/admin/inventory/movements', permissions: ['inventory.view'] },
    ]
  },
  {
    key: 'purchasing',
    label: 'purchasing',
    icon: ShoppingCart,
    children: [
      { label: 'Goods Receipts', to: '/admin/purchasing/goods-receipts', permissions: ['products.view'] },
    ]
  },
  {
    key: 'sales',
    label: 'Sales',
    icon: Banknote,
    children: [
      { label: 'Orders', to: '/admin/sales/orders', permissions: ['orders.view'] },
      { label: 'Payments', to: '/admin/sales/payments', permissions: ['payments.view'] },
      { label: 'Invoices', to: '/admin/sales/invoices', permissions: ['invoices.view'] },
      { label: 'Deliveries', to: '/admin/sales/deliveries', permissions: ['deliveries.view'] },
      { label: 'Warranty Claims', to: '/admin/sales/warranty-claims', permissions: ['warranty_claims.view'] },
      { label: 'Delivery Charges', to: '/admin/sales/delivery-chargers', permissions: ['delivery_charges.view'] }
    ]
  },
  {
    key: 'gateway',
    label: 'Payment Gateway',
    icon: CreditCard,
    children: [
      { label: 'Overview', to: '/admin/gateway/overview', permissions: ['payments.view'] },
      { label: 'Transactions', to: '/admin/gateway/transactions', permissions: ['payments.view'] },
      { label: 'Payment Attempts', to: '/admin/gateway/attempts', permissions: ['payments.view'] },
      { label: 'Unresolved Payments', to: '/admin/gateway/unresolved', permissions: ['payments.view'] },
      { label: 'Reconciliation', to: '/admin/gateway/reconciliation', permissions: ['payments.view'] },
      { label: 'Refund Management', to: '/admin/gateway/refunds', permissions: ['payments.view'] },
      { label: 'Notifications', to: '/admin/gateway/notifications', permissions: ['payments.view'] },
      { label: 'Audit Log', to: '/admin/gateway/audit', permissions: ['payments.view'] },
      { label: 'Integration Status', to: '/admin/gateway/integration', permissions: ['payments.view'] }
    ]
  },
  {
    key: 'marketing',
    label: 'Marketing',
    icon: Megaphone,
    children: [
      { label: 'Merchant Center', to: '/admin/marketing/merchant-center', permissions: ['products.view'] },
      { label: 'Promotions', to: '/admin/marketing/promotions', permissions: ['promotions.view'] },
      { label: 'Campaign Frames', to: '/admin/marketing/campaign-frames', permissions: ['discount_campaigns.view']},
      { label: 'Combo Offers', to: '/admin/marketing/combo-offers', permissions: ['combo_offers.view'] },
      { label: 'Discount Campaigns', to: '/admin/marketing/discount-campaigns', permissions: ['discount_campaigns.view']},
    ]
  },
  {
    key: 'website-management',
    label: 'Website Management',
    icon: LayoutTemplate,
    children: [
      { label: 'Homepage Sections', to: '/admin/marketing/homepage-sections', permissions: ['homepage_sections.view'] },
      { label: 'Homepage Banners', to: '/admin/marketing/homepage-banners', permissions: ['homepage_banners.view']},
      { label: 'FAQs', to: '/admin/marketing/faqs', permissions: ['faqs.view'] },
      { label: 'Contact Information', to: '/admin/website-management/contact-information', permissions: ['contact_information.view'] },
      { label: 'Stock Confirmation', to: '/admin/website-management/stock-confirmation', permissions: ['stock_confirmation.view'] },
      { label: 'Website Themes', to: '/admin/marketing/website-themes', permissions: ['website_themes.view']},
    ]
  },
  {
    key: 'reports',
    label: 'Reports',
    icon: BarChart3,
    children: [
      { label: 'Reports & Analytics', to: '/admin/reports', permissions: ['reports.view'] }
    ]
  },
  {
    key: 'administration',
    label: 'Administration',
    icon: Settings,
    children: [
      { label: 'Users', to: '/admin/administration/users', permissions: ['users.view'] },
      { label: 'Roles', to: '/admin/administration/roles', permissions: ['roles.view'] },
      { label: 'Audit Logs', to: '/admin/administration/audit-log', permissions: ['audit_logs.view'] },
      { label: 'Notification Settings', to: '/admin/administration/notification-settings', permissions: ['notifications.view'] },
      { label: 'Notification History', to: '/admin/administration/notification-history', permissions: ['notifications.view'] },
      { label: 'Permissions', to: '/admin/administration/assign-permissions', permissions: ['roles.view', 'roles.manage', 'permissions.view', 'permissions.manage'] },
    ]
  }
]

const menus = computed(() =>
  menuDefinitions
    .map((menu) => ({
      ...menu,
      children: menu.children.filter((child) => hasAllPermissions(child.permissions))
    }))
    .filter((menu) => menu.children.length)
)

const openMenu = ref(null)
const showLogoutConfirmation = ref(false)
const logoutInProgress = ref(false)
const cancelLogoutButton = ref(null)
const logoutButton = ref(null)
let previousBodyOverflow = ''

watch(
  [() => route.path, menus],
  ([path, visibleMenus]) => {
    const currentMenu = visibleMenus.find((menu) =>
      menu.children.some((child) => path.startsWith(child.to))
    )

    if (currentMenu) {
      openMenu.value = currentMenu.key
    } else if (!visibleMenus.some((menu) => menu.key === openMenu.value)) {
      openMenu.value = null
    }
  },
  { immediate: true }
)

const toggleMenu = (menu) => {
  openMenu.value = openMenu.value === menu ? null : menu
}

const isGroupActive = (menu) =>
    menu.children.some(c => route.path.startsWith(c.to))

function onLogoutDialogKeydown(event) {
  if (event.key === 'Escape' && !logoutInProgress.value) {
    showLogoutConfirmation.value = false
    return
  }

  if (event.key !== 'Tab') return
  const dialog = document.querySelector('.logout-dialog')
  const focusable = dialog?.querySelectorAll('button:not(:disabled)')
  if (!focusable?.length) return

  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

watch(showLogoutConfirmation, async (isOpen) => {
  if (isOpen) {
    previousBodyOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onLogoutDialogKeydown)
    await nextTick()
    cancelLogoutButton.value?.focus()
  } else {
    document.body.style.overflow = previousBodyOverflow
    window.removeEventListener('keydown', onLogoutDialogKeydown)
    logoutButton.value?.focus()
  }
})

onBeforeUnmount(() => {
  document.body.style.overflow = previousBodyOverflow
  window.removeEventListener('keydown', onLogoutDialogKeydown)
})

const logout = async () => {
  if (logoutInProgress.value) return
  logoutInProgress.value = true
  try {
    await logoutSession().catch(() => undefined)
    showLogoutConfirmation.value = false
    await router.replace('/login')
  } finally {
    logoutInProgress.value = false
  }
}

const emit = defineEmits([
  "close-mobile"
])
</script>

<template>
  <aside
      class="sidebar"
      :class="{
    collapsed,
    'mobile-open': mobileOpen
  }"
  >

    <!-- Header -->
<div class="sidebar-header">
  <div class="sidebar-logo">
    <img src="/SWLogo.png" alt="South West" />
  </div>

  <button
    class="mobile-close-button"
    type="button"
    aria-label="Close navigation"
    @click="emit('close-mobile')"
  >
    <X :size="20" :stroke-width="1.8" />
  </button>
</div>

    <!-- Navigation -->
    <nav class="sidebar-nav">

      <router-link
          to="/admin/dashboard"
          v-if="hasPermission('dashboard.view')"
          class="nav-item"
          active-class="active"
          title="Dashboard"
          @click="emit('close-mobile')"
      >
        <span class="icon"><LayoutDashboard :size="18" :stroke-width="1.75" /></span>
        <span class="label">Dashboard</span>
      </router-link>

      <div v-for="menu in menus" :key="menu.key" class="nav-section">

        <button
            class="nav-item nav-parent"
            :class="{ 'group-active': isGroupActive(menu) }"
            :title="menu.label"
            @click="toggleMenu(menu.key)"
        >
          <span class="nav-left">
            <span class="icon"><component :is="menu.icon" :size="18" :stroke-width="1.75" /></span>
            <span class="label">{{ menu.label }}</span>
          </span>

          <span class="arrow" :class="{ rotated: openMenu === menu.key }">
            <ChevronRight :size="16" :stroke-width="2" />
          </span>
        </button>

        <Transition name="submenu">
          <div
              v-if="openMenu === menu.key && !collapsed"
              class="submenu"
          >
            <router-link
                v-for="child in menu.children"
                :key="child.to"
                :to="child.to"
                class="submenu-item"
                :class="{ 'submenu-current': child.to === '/admin/marketing/combo-offers' && route.path.startsWith(child.to + '/') }"
                :aria-current="child.to === '/admin/marketing/combo-offers' && route.path.startsWith(child.to + '/') ? 'location' : undefined"
                @click="emit('close-mobile')"
            >
              <span class="submenu-dot"></span>
              <span>{{ child.label }}</span>
            </router-link>
          </div>
        </Transition>

      </div>

    </nav>

    <!-- Footer -->
    <div class="sidebar-footer">
      <button ref="logoutButton" class="logout-button" title="Logout" @click="showLogoutConfirmation = true">
        <span class="icon"><LogOut :size="18" :stroke-width="1.75" /></span>
        <span class="label">Logout</span>
      </button>
    </div>

  </aside>

  <Teleport to="body">
    <div
      v-if="showLogoutConfirmation"
      class="logout-modal-backdrop"
      @click.self="!logoutInProgress && (showLogoutConfirmation = false)"
    >
      <section
        class="logout-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="logout-dialog-title"
        aria-describedby="logout-dialog-message"
      >
        <div class="logout-dialog-icon" aria-hidden="true"><LogOut :size="22" :stroke-width="1.8" /></div>
        <h2 id="logout-dialog-title">Logout</h2>
        <p id="logout-dialog-message">Are you sure you want to logout?</p>
        <div class="logout-dialog-actions">
          <button ref="cancelLogoutButton" type="button" class="logout-cancel" :disabled="logoutInProgress" @click="showLogoutConfirmation = false">Cancel</button>
          <button type="button" class="logout-confirm" :disabled="logoutInProgress" @click="logout">
            <LogOut :size="16" :stroke-width="1.8" />
            {{ logoutInProgress ? 'Logging out…' : 'Logout' }}
          </button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.logout-modal-backdrop {
  position: fixed;
  z-index: 2000;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgb(15 23 42 / 48%);
  backdrop-filter: blur(2px);
}

.logout-dialog {
  width: min(100%, 420px);
  padding: 28px;
  border: 1px solid var(--color-border-light, #e5e7eb);
  border-radius: var(--radius-lg, 14px);
  background: var(--color-surface, #fff);
  box-shadow: 0 24px 70px rgb(15 23 42 / 22%);
}

.logout-dialog-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin-bottom: 16px;
  border-radius: 12px;
  background: var(--color-danger-bg, #fef2f2);
  color: var(--color-danger, #b91c1c);
}

.logout-dialog h2 { margin: 0 0 8px; color: var(--color-text-primary, #111827); font-size: 20px; }
.logout-dialog p { margin: 0; color: var(--color-text-secondary, #6b7280); font-size: 14px; line-height: 1.5; }
.logout-dialog-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 26px; }
.logout-dialog-actions button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-width: 96px; height: 40px; padding: 0 14px; border: 1px solid transparent; border-radius: var(--radius-lg, 8px); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
.logout-dialog-actions button:focus-visible { outline: 3px solid var(--color-primary-light, rgb(37 99 235 / 24%)); outline-offset: 2px; }
.logout-dialog-actions button:disabled { opacity: .6; cursor: wait; }
.logout-cancel { border-color: var(--color-border, #d1d5db) !important; background: var(--color-surface, #fff); color: var(--color-text-primary, #111827); }
.logout-confirm { background: var(--color-danger, #b91c1c); color: #fff; }
.logout-confirm:hover:not(:disabled) { filter: brightness(.92); }

.sidebar-logo {
  width: 190px;
  max-width: 100%;
  height: 48px;
  flex-shrink: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: center;
}

.sidebar-logo img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  object-position: center;
}

.sidebar.collapsed .sidebar-logo {
  width: 48px;
  justify-content: center;
}

.sidebar.collapsed .sidebar-logo img {
  object-position: center;
}

.sidebar {
  width: var(--sidebar-width);
  height: 100vh;
  height: 100dvh;   /* correct height under mobile browser bars */

  background: var(--color-sidebar);
  color: var(--color-text-light);

  display: flex;
  flex-direction: column;

  position: fixed;
  top: 0;
  left: 0;

  z-index: 1000;

  transition:
      width var(--transition-normal),
      transform var(--transition-normal);
}

/* =========================================================
   COLLAPSED DESKTOP
   ========================================================= */

.sidebar.collapsed {
  width: var(--sidebar-collapsed-width);
}


/* =========================================================
   SIDEBAR HEADER
   ========================================================= */

.sidebar-header {
  height: var(--topbar-height);
  flex-shrink: 0;

  display: flex;
  align-items: center;

  padding: 0 var(--spacing-xl);

  border-bottom: 1px solid var(--color-sidebar-border);
}

.logo {
  width: 36px;
  height: 36px;

  flex-shrink: 0;

  border-radius: var(--radius-lg);

  background: var(--color-primary);

  display: flex;
  align-items: center;
  justify-content: center;

  font-size: var(--font-size-md);
  font-weight: var(--font-weight-bold);

  letter-spacing: 0.5px;

  margin-right: var(--spacing-md);
}

.brand {
  min-width: 0;
}

.brand h2 {
  margin: 0;

  font-size: var(--font-size-lg);
  font-weight: var(--font-weight-semibold);

  line-height: 1.2;

  white-space: nowrap;
}

.brand span {
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);

  text-transform: uppercase;
  letter-spacing: 0.8px;

  white-space: nowrap;
}


/* =========================================================
   NAVIGATION
   ========================================================= */

.sidebar-nav {
  flex: 1;
  min-height: 0;

  padding: var(--spacing-lg) var(--spacing-md);

  overflow-y: auto;
  overflow-x: hidden;

  scrollbar-width: none;
}

.sidebar-nav::-webkit-scrollbar {
  display: none;
}

.nav-item {
  width: 100%;
  min-height: 40px;

  border: none;
  background: transparent;

  color: var(--color-text-muted);

  display: flex;
  align-items: center;

  padding: 0 var(--spacing-md);

  border-radius: var(--radius-lg);

  cursor: pointer;

  font-size: var(--font-size-md);
  font-weight: var(--font-weight-medium);

  margin-bottom: 2px;

  text-decoration: none;

  transition:
      background var(--transition-normal),
      color var(--transition-normal);
}

.nav-item:hover {
  background: var(--color-sidebar-hover);
  color: var(--color-text-light);
}

.nav-item.active {
  background: var(--color-primary);
  color: var(--color-text-light);
}

.nav-parent {
  justify-content: space-between;
  font-family: inherit;
}

.nav-parent.group-active {
  color: var(--color-text-light);
}

.nav-left {
  display: flex;
  align-items: center;

  min-width: 0;
}

.icon {
  width: 20px;
  height: 20px;

  margin-right: var(--spacing-md);

  display: flex;
  align-items: center;
  justify-content: center;

  flex-shrink: 0;
}

.label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.arrow {
  display: flex;
  align-items: center;

  color: var(--color-text-muted);

  flex-shrink: 0;

  transition: transform var(--transition-normal);
}

.arrow.rotated {
  transform: rotate(90deg);
}


/* =========================================================
   SUBMENU
   ========================================================= */

.submenu {
  margin: 2px 0 var(--spacing-sm) 29px;

  padding-left: var(--spacing-sm);

  border-left: 1px solid var(--color-sidebar-border);
}

.submenu-item {
  display: flex;
  align-items: center;

  gap: 10px;

  min-height: 34px;

  padding: 6px var(--spacing-md);

  color: var(--color-text-muted);

  text-decoration: none;

  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);

  border-radius: var(--radius-md);

  transition:
      background var(--transition-normal),
      color var(--transition-normal);
}

.submenu-item:hover {
  background: var(--color-sidebar-hover);
  color: var(--color-text-light);
}

.submenu-item.router-link-exact-active,
.submenu-item.submenu-current {
  background: var(--color-sidebar-hover);
  color: var(--color-text-light);

  font-weight: var(--font-weight-semibold);
}

.submenu-dot {
  width: 5px;
  height: 5px;

  border-radius: var(--radius-full);

  background: var(--color-sidebar-border);

  flex-shrink: 0;
}

.submenu-item.router-link-exact-active .submenu-dot,
.submenu-item.submenu-current .submenu-dot {
  background: var(--color-primary);
}


/* =========================================================
   SUBMENU ANIMATION
   ========================================================= */

.submenu-enter-active,
.submenu-leave-active {
  transition:
      opacity var(--transition-fast),
      transform var(--transition-fast);
}

.submenu-enter-from,
.submenu-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}


/* =========================================================
   FOOTER
   ========================================================= */

.sidebar-footer {
  flex-shrink: 0;

  padding: var(--spacing-md);

  border-top: 1px solid var(--color-sidebar-border);
}

.logout-button {
  width: 100%;
  height: 40px;

  border: none;
  background: transparent;

  color: var(--color-text-muted);

  display: flex;
  align-items: center;

  padding: 0 var(--spacing-md);

  border-radius: var(--radius-lg);

  cursor: pointer;

  font-size: var(--font-size-md);
  font-weight: var(--font-weight-medium);

  transition:
      background var(--transition-normal),
      color var(--transition-normal);
}

.logout-button:hover {
  background: var(--color-danger);
  color: var(--color-text-light);
}


/* =========================================================
   COLLAPSED DESKTOP
   ========================================================= */

.sidebar.collapsed .sidebar-header {
  justify-content: center;
  padding: 0;
}

.sidebar.collapsed .logo {
  margin-right: 0;
}

.sidebar.collapsed .brand,
.sidebar.collapsed .label,
.sidebar.collapsed .arrow {
  display: none;
}

.sidebar.collapsed .nav-item,
.sidebar.collapsed .logout-button {
  justify-content: center;
  padding: 0;
}

.sidebar.collapsed .icon {
  margin-right: 0;
}

.mobile-close-button {
  display: none;

  width: 36px;
  height: 36px;

  align-items: center;
  justify-content: center;

  margin-left: auto;

  border: none;
  border-radius: var(--radius-lg);

  background: transparent;
  color: var(--color-text-muted);

  cursor: pointer;

  transition:
      background var(--transition-normal),
      color var(--transition-normal);
}

.mobile-close-button:hover {
  background: var(--color-sidebar-hover);
  color: var(--color-text-light);
}

/* =========================================================
   LARGE DESKTOP
   ========================================================= */

@media (min-width: 1440px) {

  .sidebar {
    width: var(--sidebar-width);
  }

  .sidebar-nav {
    padding-left: var(--spacing-lg);
    padding-right: var(--spacing-lg);
  }
}


/* =========================================================
   TABLET
   769px - 1199px
   ========================================================= */

@media (min-width: 769px) and (max-width: 1199px) {

  .sidebar {
    width: 220px;
  }

  .sidebar.collapsed {
    width: var(--sidebar-collapsed-width);
  }

  .sidebar-header {
    padding: 0 var(--spacing-lg);
  }

  .brand h2 {
    font-size: var(--font-size-md);
  }

  .nav-item {
    font-size: var(--font-size-sm);
  }

  .submenu-item {
    font-size: var(--font-size-xs);
  }
}


/* =========================================================
   MOBILE
   481px - 768px
   ========================================================= */

@media (max-width: 768px) {

  .sidebar {
    width: var(--sidebar-width);

    transform: translateX(-100%);

    transition:
        transform var(--transition-normal),
        width var(--transition-normal);

    z-index: 1000;

  }

  .sidebar.mobile-open {
    transform: translateX(0);
  }

  /*
   * Mobile sidebar should always
   * display in full width.
   */

  .sidebar.collapsed {
    width: var(--sidebar-width);
  }

  .sidebar.collapsed .sidebar-header {
    justify-content: flex-start;
    padding: 0 var(--spacing-xl);
  }

  .sidebar.collapsed .brand,
  .sidebar.collapsed .label,
  .sidebar.collapsed .arrow {
    display: block;
  }

  .sidebar.collapsed .nav-item,
  .sidebar.collapsed .logout-button {
    justify-content: flex-start;
    padding: 0 var(--spacing-md);
  }

  .sidebar.collapsed .icon {
    margin-right: var(--spacing-md);
  }

  .sidebar.collapsed .logo {
    margin-right: var(--spacing-md);
  }

  .mobile-close-button {
    display: flex;
  }

  .sidebar-nav {
    overflow-y: auto;
  }
}


/* =========================================================
   SMALL MOBILE
   <= 480px
   ========================================================= */

@media (max-width: 480px) {

  .sidebar {
    width: 86vw;
    max-width: 300px;
  }

  .sidebar-header {
    padding: 0 var(--spacing-lg);
  }

  .brand h2 {
    font-size: var(--font-size-md);
  }

  .brand span {
    font-size: 10px;
  }

  .nav-item {
    min-height: 44px;

    font-size: var(--font-size-sm);
  }

  .submenu-item {
    min-height: 40px;

    font-size: var(--font-size-sm);
  }

  .sidebar-nav {
    padding: var(--spacing-md) var(--spacing-sm);
  }
}


/* =========================================================
   VERY SMALL DEVICES
   <= 360px
   ========================================================= */

@media (max-width: 360px) {

  .sidebar {
    width: 90vw;
  }

  .sidebar-header {
    padding: 0 var(--spacing-md);
  }

  .logo {
    width: 34px;
    height: 34px;
  }

  .nav-item {
    padding-left: var(--spacing-sm);
    padding-right: var(--spacing-sm);
  }

  .logout-button {
    padding-left: var(--spacing-sm);
    padding-right: var(--spacing-sm);
  }
}


/* =========================================================
   REDUCED MOTION
   ========================================================= */

@media (prefers-reduced-motion: reduce) {

  .sidebar,
  .nav-item,
  .submenu-item,
  .logout-button,
  .arrow,
  .submenu {
    transition: none;
  }
}
</style>
