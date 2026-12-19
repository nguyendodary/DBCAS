import { act, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { expect, it } from 'vitest'
import PrivacyPolicyPage from '../pages/PrivacyPolicyPage'
import LandingPage from '../pages/LandingPage'
import { setLocale } from '../i18n'

it('renders accurate Google OAuth privacy details in English and Vietnamese', async () => {
  await act(() => setLocale('en'))
  render(
    <MemoryRouter initialEntries={['/privacy-policy']}>
      <Routes>
        <Route path="/privacy-policy" element={<PrivacyPolicyPage />} />
      </Routes>
    </MemoryRouter>,
  )
  expect(screen.getByRole('heading', { name: 'Privacy Policy' })).toBeInTheDocument()
  expect(screen.getByText(/openid, email, profile/i)).toBeInTheDocument()
  expect(screen.getByText(/01258319907anhthu@gmail\.com/)).toBeInTheDocument()

  await act(() => setLocale('vi'))
  expect(screen.getByRole('heading', { name: 'Chính sách quyền riêng tư' })).toBeInTheDocument()
  expect(screen.getByText(/01258319907anhthu@gmail\.com/)).toBeInTheDocument()
})

it('links to /privacy-policy from the landing page footer', async () => {
  await act(() => setLocale('en'))
  render(
    <MemoryRouter>
      <LandingPage />
    </MemoryRouter>,
  )
  const destinations = screen.getAllByRole('link').map((link) => link.getAttribute('href'))
  expect(destinations.filter((href) => href === '/login')).toHaveLength(1)
  expect(destinations.filter((href) => href === '/register')).toHaveLength(1)
  const link = screen.getByRole('link', { name: 'Privacy Policy' })
  expect(link).toHaveAttribute('href', '/privacy-policy')
})
